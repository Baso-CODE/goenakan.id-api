import { Prisma } from "@prisma/client";
import { v2 as cloudinary } from "cloudinary";
import type { PrismaService } from "../../prisma/prisma.service";
import { ApiError } from "../../../utils/api-error";
import { htmlImageSources, parseLegacyImage, positiveInt, FORMATS } from "./legacy-import-policy";
import { referenceNeedles } from "./usage-policy";
import { USAGE_SOURCES } from "./usage-sources";
import { PUBLIC_IMPORT_SOURCES } from "./import-preview-sources";
import { contentSourceFilter, MAX_CONTENT_CANDIDATES, type ContentSearchScope } from "./media-content-search";
import { baseResult, filterCandidates, parsePreviewQuery, sourceGroup, suspiciousNamespace, type Candidate, type PreviewResult } from "./import-preview-policy";

const MAX_ROWS = 100_000;
const MAX_CANDIDATES = 50_000;
const PAGE_SIZE = 200;
const BUDGET_MS = 25_000; // Stops starting new operations, not a hard SQL timeout.
const PRIVATE_MODELS = new Set([
  "AttributeValue", "ProductImageMockupArea", "NewsletterCampaign", "NewsletterTemplate",
  "QuotationItem", "QuotationNote", "QuotationNoteCategory", "Quotation", "QuotationSignerAudit",
  "Invoice", "InvoiceSignerAudit", "InvoiceItem", "InvoiceNote", "NoteTemplate", "ShipmentNote", "ShipmentNoteCategory",
  "OrderProduct", "ReplacementOrderProduct", "PurchaseOrderItem", "CartItem", "WebOrderItem",
  "VendorPriceRecord", "ClientPurchaseOrder", "User", "Sales", "CustomerProfile", "CrmMessageTemplate", "CrmLeadNote",
]);
type Delegate = { findMany(args: object): Promise<Record<string, unknown>[]> };
function budget(deadline: number) {
  if (Date.now() >= deadline) throw new ApiError("Preview time budget exceeded; retry with a smaller page or ask an administrator to review scan performance", 503);
}
function identifier(value: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error("Invalid usage registry identifier");
  return Prisma.raw("`" + value + "`");
}

// Read every allowlisted public source before filtering to retain cross-module
// classifications and detect inconsistent identity/version references.
export async function collectImportCandidates(prisma: PrismaService, cloudName: string, deadline: number, contentSearch?: ContentSearchScope) {
  const delegates = prisma as unknown as Record<string, Delegate>;
  const candidates = new Map<string, Candidate>();
  let scannedRows = 0, unsupportedReferences = 0;
  for (const source of PUBLIC_IMPORT_SOURCES) {
    const group = sourceGroup(source.model);
    if (contentSearch && contentSearch.group !== "all" && contentSearch.group !== group) continue;
    const where = contentSearch ? { AND: [source.where ?? {}, contentSourceFilter(source.model, contentSearch.q)] } : source.where ?? {};
    const select: Record<string, boolean> = { id: true };
    for (const field of source.fields) {
      select[field.url] = true;
      if (field.id) select[field.id] = true;
      if (field.alt) select[field.alt] = true;
    }
    let cursor: string | number | undefined;
    for (;;) {
      budget(deadline);
      const rows = await delegates[source.model].findMany({ where, select, orderBy: { id: "asc" }, take: PAGE_SIZE, ...(cursor !== undefined ? { cursor: { id: cursor }, skip: 1 } : {}) });
      for (const row of rows) {
        if (typeof row.id !== "string" && typeof row.id !== "number") throw new Error("Unexpected public source ID type");
        if (++scannedRows > MAX_ROWS) throw new ApiError("Preview row limit exceeded; administrator review required", 503);
        for (const field of source.fields) {
          const raw = row[field.url];
          if (typeof raw !== "string" || !raw.trim()) continue;
          for (const url of field.html ? htmlImageSources(raw) : [raw.trim()]) {
            const parsed = parseLegacyImage(url, cloudName);
            if (!parsed) { unsupportedReferences++; continue; }
            const declared = field.id ? row[field.id] : null;
            const conflict = typeof declared === "string" && Boolean(declared) && declared !== parsed.publicId;
            const rawAlt = field.alt ? row[field.alt] : null;
            const altText = typeof rawAlt === "string" ? rawAlt.trim().slice(0, 255) || null : null;
            // MySQL may compare public IDs case-insensitively: block case collisions.
            const key = parsed.publicId.toLowerCase();
            const old = candidates.get(key);
            if (old) {
              old.references++;
              old.conflict ||= conflict || old.publicId !== parsed.publicId || old.url !== parsed.url;
              if (old.altText !== altText) old.altText = null;
              if (!old.groups.includes(group)) old.groups.push(group);
              if (!old.models.includes(source.model)) old.models.push(source.model);
            } else {
              candidates.set(key, { publicId: parsed.publicId, url: parsed.url, altText, groups: [group], models: [source.model], references: 1, conflict });
              if (contentSearch && candidates.size > MAX_CONTENT_CANDIDATES) throw new ApiError("Too many matching images; narrow the content title or choose a source", 400);
              if (candidates.size > MAX_CANDIDATES) throw new ApiError("Preview candidate limit exceeded; administrator review required", 503);
            }
          }
        }
      }
      if (rows.length < PAGE_SIZE) break;
      cursor = rows[rows.length - 1].id as string | number;
    }
  }
  budget(deadline);
  return { candidates: [...candidates.values()].sort((a,b) => a.publicId < b.publicId ? -1 : a.publicId > b.publicId ? 1 : 0), scannedRows, unsupportedReferences };
}

function privateSources() {
  const sources = USAGE_SOURCES.filter(s => PRIVATE_MODELS.has(s.model));
  if (sources.length !== PRIVATE_MODELS.size || new Set(sources.map(s => s.model)).size !== PRIVATE_MODELS.size) throw new Error("Incomplete private reference registry");
  const productImage = USAGE_SOURCES.find(s => s.model === "ProductImage");
  const masks = productImage?.fields.filter(f => f.column === "colorMaskUrl" || f.column === "colorMaskPublicId") ?? [];
  if (!productImage || masks.length !== 2) throw new Error("Incomplete color mask registry");
  return [...sources, { ...productImage, fields: masks }];
}

// Scan known non-public/mixed-use fields for the page, not per gallery tile.
// Return flags only. Missing tables, columns, or bad counts fail closed.
export async function findPrivateReferences(prisma: PrismaService, candidates: Candidate[], deadline: number): Promise<Set<string>> {
  const blocked = new Set<string>();
  if (!candidates.length) return blocked;
  if (candidates.length > 10) throw new Error("Private check batch too large");
  for (const source of privateSources()) {
    budget(deadline);
    const active = candidates.filter(c => !blocked.has(c.publicId));
    if (!active.length) break; // Every candidate already blocked; no need to query more.
    const expressions = active.map((candidate, i) => {
      const name = candidate.publicId.split("/").pop() ?? "";
      const needles = [...new Set([...referenceNeedles({ id: "", url: candidate.url, publicId: candidate.publicId, archivedAt: null }), JSON.stringify(candidate.publicId.toLowerCase()), JSON.stringify(name.toLowerCase())])].filter(Boolean);
      const predicates: Prisma.Sql[] = [];
      for (const field of source.fields) {
        // New candidates have no MediaAsset ID yet; check URLs and public IDs.
        if (field.mode === "assetId") continue;
        const value = Prisma.sql`LOWER(CAST(${identifier(field.column)} AS CHAR))`;
        predicates.push(Prisma.sql`${value} = ${candidate.publicId.toLowerCase()}`);
        if (field.mode === "publicId" && name) predicates.push(Prisma.sql`${value} = ${name.toLowerCase()}`);
        for (const needle of needles) predicates.push(Prisma.sql`LOCATE(${needle}, ${value}) > 0`);
      }
      if (!predicates.length) throw new Error("Empty private reference source");
      return Prisma.sql`COALESCE(MAX(CASE WHEN (${Prisma.join(predicates, " OR ")}) THEN 1 ELSE 0 END), 0) AS ${identifier("c" + i)}`;
    });
    const rows = await prisma.$queryRaw<Record<string, bigint | number | string>[]>(Prisma.sql`SELECT ${Prisma.join(expressions, ", ")} FROM ${identifier(source.table)}`);
    if (rows.length !== 1) throw new Error("Unexpected privacy query result");
    active.forEach((candidate, i) => {
      const raw = rows[0]["c" + i];
      if (raw === null || raw === undefined || ![0, 1].includes(Number(raw))) throw new Error("Unexpected privacy flag");
      if (Number(raw) === 1) blocked.add(candidate.publicId);
    });
  }
  budget(deadline);
  return blocked;
}

// Metadata verification cannot be used as a general URL fetcher. Only canonical,
// versioned Cloudinary URLs obtained from the server's allowlisted sources pass.
export async function verifyImportCandidate(c: Candidate, cloudName: string, deadline: number): Promise<PreviewResult> {
  const base = baseResult(c);
  budget(deadline);
  if (c.conflict || suspiciousNamespace(c.publicId) || !parseLegacyImage(c.url, cloudName)) return { ...base, status: "skipped", reason: "IDENTITY_OR_NAMESPACE_REVIEW" };
  try {
    const info = await cloudinary.api.resource(c.publicId, { resource_type: "image", type: "upload" });
    budget(deadline);
    const parsed = typeof info.secure_url === "string" ? parseLegacyImage(info.secure_url, cloudName) : null;
    if (!parsed || parsed.url !== c.url || info.public_id !== c.publicId || info.resource_type !== "image" || info.type !== "upload" || typeof info.asset_id !== "string" || !info.asset_id || (info.access_mode && info.access_mode !== "public") || (info.access_control != null && (!Array.isArray(info.access_control) || info.access_control.length > 0))) return { ...base, status: "skipped", reason: "CLOUDINARY_IDENTITY_OR_ACCESS_MISMATCH" };
    if (!FORMATS.has(info.format) || parsed.format !== info.format || !positiveInt(info.bytes) || !positiveInt(info.width) || !positiveInt(info.height)) return { ...base, status: "skipped", reason: "UNSUPPORTED_METADATA" };
    const response = await fetch(c.url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(Math.max(1, Math.min(5_000, deadline - Date.now()))) });
    budget(deadline);
    if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/")) return { ...base, status: "skipped", reason: "PUBLIC_URL_CHECK_FAILED" };
    return { ...base, status: "ready", publicId: c.publicId, metadata: { assetId: info.asset_id, url: c.url, publicId: c.publicId, format: info.format, bytes: info.bytes, width: info.width, height: info.height, originalName: `${c.publicId.split("/").pop()}.${info.format}`.slice(0,255), altText: c.altText } };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const e = error as { http_code?: number; error?: { http_code?: number } };
    const code = e.http_code ?? e.error?.http_code;
    if ([401,403,420,429].includes(Number(code))) throw new ApiError("Cloudinary access or quota issue; preview stopped", 503);
    return { ...base, status: code === 404 ? "skipped" : "error", reason: code === 404 ? "CLOUDINARY_NOT_FOUND" : "METADATA_VERIFICATION_FAILED" };
  }
}

let inFlight = false;
let nextAllowedAt = 0;
export async function withImportScan<T>(operation: (deadline: number) => Promise<T>): Promise<T> {
  if (inFlight || Date.now() < nextAllowedAt) throw new ApiError("Another import preview or registration is running or cooling down", 429);
  inFlight = true;
  try {
    return await operation(Date.now() + BUDGET_MS);
  } finally {
    inFlight = false;
    nextAllowedAt = Date.now() + 2_000;
  }
}

export async function previewExistingMedia(prisma: PrismaService, query: Record<string, unknown>) {
  const input = parsePreviewQuery(query);
  return withImportScan(async (deadline) => {
  try {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    if (!cloudName) throw new ApiError("Cloudinary configuration unavailable", 503);
    const collected = await collectImportCandidates(prisma, cloudName, deadline);
    const filtered = filterCandidates(collected.candidates, input.source, input.q);
    const offset = (input.page - 1) * input.limit;
    const page = filtered.slice(offset, offset + input.limit);
    budget(deadline);
    const assets = page.length ? await prisma.mediaAsset.findMany({ where: { publicId: { in: page.map(c => c.publicId) } }, select: { publicId: true, url: true, archivedAt: true } }) : [];
    const existing = new Map(assets.map(a => [a.publicId.toLowerCase(), a]));
    const eligible = page.filter(c => !c.conflict && !suspiciousNamespace(c.publicId) && !existing.has(c.publicId.toLowerCase()));
    // No partial privacy results are accepted. Fail closed on DB/registry errors.
    let privateRefs: Set<string>;
    try { privateRefs = await findPrivateReferences(prisma, eligible, deadline); }
    catch { throw new ApiError("Private reference check incomplete; no preview candidates approved", 503); }
    const data: PreviewResult[] = [];
    for (const c of page) {
      budget(deadline);
      const base = baseResult(c);
      const registered = existing.get(c.publicId.toLowerCase());
      if (c.conflict || suspiciousNamespace(c.publicId)) data.push({ ...base, status: "skipped", reason: "IDENTITY_OR_NAMESPACE_REVIEW" });
      else if (registered) {
        if (registered.publicId !== c.publicId || registered.url !== c.url) data.push({ ...base, status: "skipped", reason: "REGISTERED_IDENTITY_COLLISION" });
        else data.push({ ...base, status: "existing", archived: Boolean(registered.archivedAt), reason: "ALREADY_REGISTERED" });
      } else if (privateRefs.has(c.publicId)) data.push({ ...base, status: "skipped", reason: "PRIVATE_OR_INTERNAL_REFERENCE" });
      else data.push(await verifyImportCandidate(c, cloudName, deadline));
    }
    budget(deadline);
    return {
      data,
      meta: { source: input.source, page: input.page, limit: input.limit, totalCandidates: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / input.limit)), hasNext: offset + input.limit < filtered.length, scannedRows: collected.scannedRows, unsupportedReferences: collected.unsupportedReferences, scannedAt: new Date().toISOString(), ready: data.filter(r => r.status === "ready").length, existing: data.filter(r => r.status === "existing").length, skipped: data.filter(r => r.status === "skipped").length, errors: data.filter(r => r.status === "error").length, dbWrites: 0, cloudinaryWrites: 0 },
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // No provider response, internal row data or credentials in API errors.
    throw new ApiError("Import preview unavailable; check database and source registry", 503);
  }
  });
}
