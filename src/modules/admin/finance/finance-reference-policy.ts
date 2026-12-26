/** The MIDTRANS: namespace is written only by payment recording services. */
export function isMidtransReference(reference: unknown): boolean {
  return typeof reference === "string" && /^MIDTRANS:/i.test(reference.trim());
}
