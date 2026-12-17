import { ApiError } from "../../../utils/api-error";

type PicFields = { prefix: string; name: string; email: string | null; phone: string | null };
type ExistingPic = { id: string; prefix: string | null; name: string; email: string | null; phone: string | null; _count: { orders: number; quotations: number; replacementOrders: number } };
const fail = (message: string, status = 400): never => { throw new ApiError(message, status); };
function text(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") return fail("Data PIC tidak valid.");
  return value.trim();
}
function fields(value: Record<string, unknown>): PicFields {
  return { prefix: text(value.prefix), name: text(value.name), email: text(value.email) || null, phone: text(value.phone) || null };
}
function parseRows(input: unknown) {
  if (!Array.isArray(input)) return fail("Data PIC harus berupa daftar.");
  return input.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return fail("Data PIC tidak valid.");
    const record = row as Record<string, unknown>;
    const id = text(record.id);
    const data = fields(record);
    if (!data.name && (id || data.email || data.phone || data.prefix)) return fail("Nama PIC wajib diisi.");
    return { id, data };
  }).filter(row => Boolean(row.data.name));
}
export function normalizeNewClientPics(input: unknown): PicFields[] | undefined {
  if (input === undefined) return undefined;
  return parseRows(input).map(row => {
    if (row.id) return fail("PIC baru tidak boleh menggunakan ID existing.");
    return row.data;
  });
}
export function buildClientPicMutation(existing: ExistingPic[], input: unknown, mode: unknown, originalIds: unknown) {
  if (input === undefined) {
    if (mode !== undefined || originalIds !== undefined) return fail("Data pembaruan PIC tidak lengkap.");
    return undefined;
  }
  const rows = parseRows(input);
  if (mode !== "by-id") {
    if (mode !== undefined || originalIds !== undefined || rows.some(row => row.id)) return fail("Format pembaruan PIC tidak valid.");
    // Compatibility with legacy clients: never replace existing PICs by position.
    if (existing.length) {
      const key = (x: PicFields) => JSON.stringify(x);
      const before = existing.map(row => key(fields({ prefix: row.prefix, name: row.name, email: row.email, phone: row.phone }))).sort();
      const after = rows.map(row => key(row.data)).sort();
      if (JSON.stringify(before) === JSON.stringify(after)) return undefined;
      return fail("Data PIC berubah. Muat ulang halaman menggunakan admin terbaru sebelum menyimpan.", 409);
    }
    return rows.length ? { create: rows.map(row => row.data) } : undefined;
  }
  let snapshot: unknown = originalIds;
  if (typeof snapshot === "string") {
    try { snapshot = JSON.parse(snapshot); } catch { return fail("Snapshot PIC tidak valid."); }
  }
  if (!Array.isArray(snapshot) || !snapshot.every(x => typeof x === "string" && x.length > 0)) return fail("Snapshot PIC tidak valid.");
  const currentIds = existing.map(row => row.id).sort();
  if (JSON.stringify([...snapshot].sort()) !== JSON.stringify(currentIds)) return fail("Daftar PIC sudah berubah. Muat ulang halaman terlebih dahulu.", 409);
  const known = new Map(existing.map(row => [row.id, row]));
  const seen = new Set<string>();
  const update: { where: { id: string }; data: PicFields }[] = [];
  const create: PicFields[] = [];
  for (const row of rows) {
    if (!row.id) { create.push(row.data); continue; }
    if (!known.has(row.id) || seen.has(row.id)) return fail("ID PIC tidak valid atau tidak dimiliki Client ini.");
    seen.add(row.id);
    update.push({ where: { id: row.id }, data: row.data });
  }
  const removed = existing.filter(row => !seen.has(row.id));
  if (removed.some(row => row._count.orders || row._count.quotations || row._count.replacementOrders)) return fail("PIC tidak dapat dihapus karena masih digunakan pada Order, Quotation atau Replacement Order.", 409);
  return {
    update,
    create,
    delete: removed.map(row => ({ id: row.id, orders: { none: {} }, quotations: { none: {} }, replacementOrders: { none: {} } })),
  };
}
