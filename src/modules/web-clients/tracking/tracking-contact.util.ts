export function normalizeTrackingPhone(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const raw = value.trim();

  if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) {
    return null;
  }

  let phone = raw.replace(/\D/g, "");

  if (phone.startsWith("00")) {
    phone = phone.slice(2);
  }

  // Normalisasi nomor seluler Indonesia
  // yang menggunakan format lokal 08xxx.
  if (phone.startsWith("08")) {
    phone = `62${phone.slice(1)}`;
  }

  if (
    phone.length < 8 ||
    phone.length > 15 ||
    phone.startsWith("0") ||
    /^(\d)\1+$/.test(phone)
  ) {
    return null;
  }

  return phone;
}

export function normalizeTrackingEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const email = value.trim().toLowerCase();

  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }

  return email;
}

export function matchesTrackingPhone(
  input: unknown,
  storedPhone: unknown,
): boolean {
  const normalizedInput = normalizeTrackingPhone(input);

  const normalizedStored = normalizeTrackingPhone(storedPhone);

  return (
    normalizedInput !== null &&
    normalizedStored !== null &&
    normalizedInput === normalizedStored
  );
}

export function matchesTrackingEmail(
  input: unknown,
  storedEmail: unknown,
): boolean {
  const normalizedInput = normalizeTrackingEmail(input);

  const normalizedStored = normalizeTrackingEmail(storedEmail);

  return (
    normalizedInput !== null &&
    normalizedStored !== null &&
    normalizedInput === normalizedStored
  );
}
