import { Prisma } from "@prisma/client";
import { ApiError } from "../../../utils/api-error";
import type { PrismaService } from "../../prisma/prisma.service";
import { collectImportCandidates, findPrivateReferences, verifyImportCandidate, withImportScan } from "./import-preview";
import { suspiciousNamespace, type Candidate, type ImportMetadata } from "./import-preview-policy";
import { metadataFingerprint, parseImportRequest } from "./import-selection";

type ItemResult = { index: number; status: "imported" | "existing" | "skipped"; reason?: string; archived?: boolean };
function deadlineCheck(deadline: number) {
  if (Date.now() >= deadline) throw new ApiError("Import validation time budget exceeded; no import performed", 503);
}

export async function importSelectedMedia(prisma: PrismaService, body: unknown, userId: string) {
  const selected = parseImportRequest(body, userId);
  return withImportScan(async (deadline) => {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    if (!cloudName) throw new ApiError("Cloudinary configuration unavailable", 503);
    try {
      const collected = await collectImportCandidates(prisma, cloudName, deadline);
      const byId = new Map(collected.candidates.map(c => [c.publicId.toLowerCase(), c]));
      const assets = await prisma.mediaAsset.findMany({ where: { publicId: { in: selected.map(s => s.publicId) } }, select: { publicId: true, url: true, archivedAt: true } });
      const registered = new Map(assets.map(a => [a.publicId.toLowerCase(), a]));
      const results: ItemResult[] = [];
      const eligible: { index: number; candidate: Candidate }[] = [];
      for (const [index, selection] of selected.entries()) {
        const c = byId.get(selection.publicId.toLowerCase());
        if (!c || c.publicId !== selection.publicId || c.conflict || suspiciousNamespace(c.publicId)) {
          results.push({ index, status: "skipped", reason: "SOURCE_CHANGED_OR_INELIGIBLE" }); continue;
        }
        const existing = registered.get(c.publicId.toLowerCase());
        if (existing) {
          results.push(existing.publicId === c.publicId && existing.url === c.url ? { index, status: "existing", archived: Boolean(existing.archivedAt), reason: "ALREADY_REGISTERED" } : { index, status: "skipped", reason: "REGISTERED_IDENTITY_COLLISION" });
          continue;
        }
        eligible.push({ index, candidate: c });
      }
      // First privacy check, then verify Cloudinary; never trust client metadata.
      const blocked = await findPrivateReferences(prisma, eligible.map(e => e.candidate), deadline);
      const ready: { index: number; candidate: Candidate; metadata: ImportMetadata }[] = [];
      for (const { index, candidate } of eligible) {
        deadlineCheck(deadline);
        if (blocked.has(candidate.publicId)) { results.push({ index, status: "skipped", reason: "PRIVATE_OR_INTERNAL_REFERENCE" }); continue; }
        const result = await verifyImportCandidate(candidate, cloudName, deadline);
        // Provider errors fail the whole request before any insert. Definitive skips may be reported per item.
        if (result.status === "error") throw new ApiError("Import metadata verification unavailable; no import performed", 503);
        if (result.status !== "ready" || !result.metadata) { results.push({ index, status: "skipped", reason: result.reason ?? "NOT_ELIGIBLE" }); continue; }
        if (metadataFingerprint(result.metadata) !== selected[index].fingerprint) { results.push({ index, status: "skipped", reason: "PREVIEW_CHANGED_REFRESH_REQUIRED" }); continue; }
        ready.push({ index, candidate, metadata: result.metadata });
      }
      // Re-read public eligibility and private references after network calls.
      // This narrows, but cannot eliminate, races with unrelated source writers.
      const finalReady: typeof ready = [];
      if (ready.length) {
        const current = await collectImportCandidates(prisma, cloudName, deadline);
        const currentById = new Map(current.candidates.map(c => [c.publicId, c]));
        const unchanged = ready.filter(r => {
          const c = currentById.get(r.candidate.publicId);
          if (!c || c.conflict || c.url !== r.metadata.url || c.altText !== r.metadata.altText) {
            results.push({ index: r.index, status: "skipped", reason: "SOURCE_CHANGED_OR_INELIGIBLE" }); return false;
          }
          return true;
        });
        const finalBlocked = await findPrivateReferences(prisma, unchanged.map(r => r.candidate), deadline);
        for (const r of unchanged) {
          if (finalBlocked.has(r.candidate.publicId)) results.push({ index: r.index, status: "skipped", reason: "PRIVATE_OR_INTERNAL_REFERENCE" });
          else finalReady.push(r);
        }
      }
      deadlineCheck(deadline);
      if (finalReady.length) {
        // A single createMany without skipDuplicates: uniqueness conflict aborts the statement.
        // Never update/restore an existing asset, even on an idempotent retry.
        const inserted = await prisma.mediaAsset.createMany({ data: finalReady.map(({ metadata: m }) => ({
          publicId: m.publicId, url: m.url, originalName: m.originalName, format: m.format,
          bytes: m.bytes, width: m.width, height: m.height, altText: m.altText,
          sha256: null, uploadedById: null, origin: "LEGACY_IMPORT",
        })) });
        if (inserted.count !== finalReady.length) throw new Error("Unexpected insert count");
        for (const r of finalReady) results.push({ index: r.index, status: "imported" });
      }
      results.sort((a,b) => a.index - b.index);
      return { data: results, meta: { requested: selected.length, imported: results.filter(r => r.status === "imported").length, existing: results.filter(r => r.status === "existing").length, skipped: results.filter(r => r.status === "skipped").length, dbWrites: finalReady.length, cloudinaryWrites: 0 } };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ApiError("Concurrent media registration; refresh preview or retry selection", 409);
      // A database transport error can occur after a committed INSERT. Never assume rollback.
      throw new ApiError("Import unavailable; refresh Media Library before retrying", 503);
    }
  });
}
