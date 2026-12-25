import { ApiError } from "../../../utils/api-error";

export type BillStatus = "UNPAID" | "PAID" | "CANCELLED";
const filters = ["OPEN", "OVERDUE", "DUE_SOON", "PAID", "CANCELLED", "ALL"] as const;
export type BillFilter = typeof filters[number];

function bad(message: string): never { throw new ApiError(message, 400); }
function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("Invalid request");
  return raw as Record<string, unknown>;
}
function keys(o: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(o).some(k => !allowed.includes(k))) bad("Unknown request field");
}
function field(value: unknown, name: string, max: number, required = true): string {
  if (typeof value !== "string") bad(name + " must be text");
  const result = value.trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f\u007f]/.test(result)) bad(name + " is invalid");
  return result;
}
export function dateOnly(value: unknown): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01") bad("Due date is invalid");
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) bad("Due date is invalid");
  return date;
}
export function wibWindow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (kind: string) => parts.find(p => p.type === kind)?.value;
  const today = dateOnly(part("year") + "-" + part("month") + "-" + part("day"));
  const through = new Date(today);
  through.setUTCDate(through.getUTCDate() + 7);
  return { today, through };
}
export function validCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z0-9]{3,5}$/.test(value);
}
const billFields = ["provider", "reference", "name", "amount", "currencyCode", "dueDate", "note"];
export function parseBill(raw: unknown) {
  const o = object(raw);
  keys(o, billFields);
  const amount = o.amount;
  // Decimal text only: no exponent, number coercion, sign, rounding or float arithmetic.
  if (typeof amount !== "string" || !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount)) bad("Amount must be a positive decimal (max 16 integer digits and 2 decimal digits)");
  if (!validCurrency(o.currencyCode)) bad("Currency is invalid");
  return {
    provider: field(o.provider, "Provider", 120),
    reference: field(o.reference, "Invoice reference", 120),
    name: field(o.name, "Bill name", 180),
    amount,
    currencyCode: o.currencyCode,
    dueDate: dateOnly(o.dueDate),
    note: o.note == null ? null : field(o.note, "Note", 1000, false) || null,
  };
}
type UpdateCommand = { action: "EDIT"; version: number; bill: ReturnType<typeof parseBill> } | { action: "MARK_PAID" | "CANCEL" | "REOPEN"; version: number };
export function parseUpdate(raw: unknown): UpdateCommand {
  const o = object(raw);
  const version = o.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || version >= 2147483647) bad("Version is invalid");
  if (o.action === "EDIT") {
    keys(o, ["action", "version", "bill"]);
    return { action: "EDIT" as const, version, bill: parseBill(o.bill) };
  }
  keys(o, ["action", "version"]);
  if (o.action !== "MARK_PAID" && o.action !== "CANCEL" && o.action !== "REOPEN") bad("Action is invalid");
  return { action: o.action, version };
}
export function nextStatus(current: BillStatus, action: ReturnType<typeof parseUpdate>["action"]): BillStatus {
  if (current === "UNPAID") {
    if (action === "EDIT") return current;
    if (action === "MARK_PAID") return "PAID";
    if (action === "CANCEL") return "CANCELLED";
  } else if (action === "REOPEN") return "UNPAID";
  throw new ApiError("Bill status changed or action is not allowed. Refresh first.", 409);
}
export function parseList(raw: unknown) {
  const o = object(raw);
  keys(o, ["page", "status", "search"]);
  const page = o.page ?? "1";
  if (typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page)) bad("Page is invalid");
  const status = o.status ?? "OPEN";
  if (typeof status !== "string" || !filters.includes(status as BillFilter)) bad("Status filter is invalid");
  return { page: Number(page), status: status as BillFilter, search: o.search === undefined ? "" : field(o.search, "Search", 120, false) };
}
export function parseHistory(raw: unknown) {
  const o = object(raw);
  keys(o, ["page"]);
  return parseList(o).page;
}
export function billState(status: BillStatus, dueDate: Date, today: Date, through: Date) {
  if (status !== "UNPAID") return status;
  if (dueDate < today) return "OVERDUE";
  if (dueDate.valueOf() === today.valueOf()) return "DUE_TODAY";
  if (dueDate <= through) return "DUE_SOON";
  return "UNPAID";
}
