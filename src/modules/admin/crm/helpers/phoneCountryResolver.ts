const PREFIX_COUNTRIES: Array<[string, string, string]> = [
  ["62", "ID", "Indonesia"],
  ["65", "SG", "Singapore"],
  ["60", "MY", "Malaysia"],
  ["61", "AU", "Australia"],
  ["63", "PH", "Philippines"],
  ["66", "TH", "Thailand"],
  ["81", "JP", "Japan"],
  ["82", "KR", "South Korea"],
  ["84", "VN", "Vietnam"],
  ["86", "CN", "China"],
  ["91", "IN", "India"],
  ["971", "AE", "United Arab Emirates"],
  ["966", "SA", "Saudi Arabia"],
  ["44", "GB", "United Kingdom"],
  ["49", "DE", "Germany"],
  ["33", "FR", "France"],
  ["31", "NL", "Netherlands"],
  ["1", "US", "United States / Canada"],
];

export function resolvePhoneCountry(phoneNumber?: string | null): {
  countryCode: string;
  countryName: string;
  isDomestic: boolean;
} {
  const digits = String(phoneNumber || "").replace(/\D/g, "");
  if (!digits) {
    return { countryCode: "UNKNOWN", countryName: "Unknown", isDomestic: false };
  }

  const normalized = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
  const sorted = [...PREFIX_COUNTRIES].sort((a, b) => b[0].length - a[0].length);
  for (const [prefix, code, name] of sorted) {
    if (normalized.startsWith(prefix)) {
      return {
        countryCode: code,
        countryName: name,
        isDomestic: code === "ID",
      };
    }
  }

  return {
    countryCode: "INTL",
    countryName: "Other International",
    isDomestic: false,
  };
}
