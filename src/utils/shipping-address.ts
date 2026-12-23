/**
 * WCR-ADDR1 shared shipping address policy. Keep this source identical in
 * backend/client; country names mirror the existing storefront country selector.
 * Completeness/format only, not geocoding or deliverability verification.
 */
const COUNTRY_NAMES = [
  "Afghanistan",
  "Albania",
  "Algeria",
  "Andorra",
  "Angola",
  "Antigua and Barbuda",
  "Argentina",
  "Armenia",
  "Australia",
  "Austria",
  "Azerbaijan",
  "Bahamas",
  "Bahrain",
  "Bangladesh",
  "Barbados",
  "Belarus",
  "Belgium",
  "Belize",
  "Benin",
  "Bhutan",
  "Bolivia",
  "Bosnia and Herzegovina",
  "Botswana",
  "Brazil",
  "Brunei",
  "Bulgaria",
  "Burkina Faso",
  "Burundi",
  "Cabo Verde",
  "Cambodia",
  "Cameroon",
  "Canada",
  "Central African Republic",
  "Chad",
  "Chile",
  "China",
  "Colombia",
  "Comoros",
  "Congo (Congo-Brazzaville)",
  "Costa Rica",
  "Croatia",
  "Cuba",
  "Cyprus",
  "Czech Republic",
  "Democratic Republic of the Congo",
  "Denmark",
  "Djibouti",
  "Dominica",
  "Dominican Republic",
  "Ecuador",
  "Egypt",
  "El Salvador",
  "Equatorial Guinea",
  "Eritrea",
  "Estonia",
  "Eswatini",
  "Ethiopia",
  "Fiji",
  "Finland",
  "France",
  "Gabon",
  "Gambia",
  "Georgia",
  "Germany",
  "Ghana",
  "Greece",
  "Grenada",
  "Guatemala",
  "Guinea",
  "Guinea-Bissau",
  "Guyana",
  "Haiti",
  "Honduras",
  "Hungary",
  "Iceland",
  "India",
  "Indonesia",
  "Iran",
  "Iraq",
  "Ireland",
  "Israel",
  "Italy",
  "Jamaica",
  "Japan",
  "Jordan",
  "Kazakhstan",
  "Kenya",
  "Kiribati",
  "Korea, North",
  "Korea, South",
  "Kuwait",
  "Kyrgyzstan",
  "Laos",
  "Latvia",
  "Lebanon",
  "Lesotho",
  "Liberia",
  "Libya",
  "Liechtenstein",
  "Lithuania",
  "Luxembourg",
  "Madagascar",
  "Malawi",
  "Malaysia",
  "Maldives",
  "Mali",
  "Malta",
  "Marshall Islands",
  "Mauritania",
  "Mauritius",
  "Mexico",
  "Micronesia",
  "Moldova",
  "Monaco",
  "Mongolia",
  "Montenegro",
  "Morocco",
  "Mozambique",
  "Myanmar",
  "Namibia",
  "Nauru",
  "Nepal",
  "Netherlands",
  "New Zealand",
  "Nicaragua",
  "Niger",
  "Nigeria",
  "North Macedonia",
  "Norway",
  "Oman",
  "Pakistan",
  "Palau",
  "Palestine",
  "Panama",
  "Papua New Guinea",
  "Paraguay",
  "Peru",
  "Philippines",
  "Poland",
  "Portugal",
  "Qatar",
  "Romania",
  "Russia",
  "Rwanda",
  "Saint Kitts and Nevis",
  "Saint Lucia",
  "Saint Vincent and the Grenadines",
  "Samoa",
  "San Marino",
  "Sao Tome and Principe",
  "Saudi Arabia",
  "Senegal",
  "Serbia",
  "Seychelles",
  "Sierra Leone",
  "Singapore",
  "Slovakia",
  "Slovenia",
  "Solomon Islands",
  "Somalia",
  "South Africa",
  "South Sudan",
  "Spain",
  "Sri Lanka",
  "Sudan",
  "Suriname",
  "Sweden",
  "Switzerland",
  "Syria",
  "Taiwan",
  "Tajikistan",
  "Tanzania",
  "Thailand",
  "Timor-Leste",
  "Togo",
  "Tonga",
  "Trinidad and Tobago",
  "Tunisia",
  "Turkey",
  "Turkmenistan",
  "Tuvalu",
  "Uganda",
  "Ukraine",
  "United Arab Emirates",
  "United Kingdom",
  "United States",
  "Uruguay",
  "Uzbekistan",
  "Vanuatu",
  "Vatican City",
  "Venezuela",
  "Vietnam",
  "Yemen",
  "Zambia",
  "Zimbabwe"
] as const;
const countryLookup = new Map<string, string>(COUNTRY_NAMES.map((name) => [name.toLowerCase(), name] as const));
export const SHIPPING_ADDRESS_ERROR_PREFIX = "Alamat pengiriman tidak valid: ";

export type ShippingField =
  | "label" | "recipient" | "phone" | "country" | "province" | "city"
  | "district" | "subDistrict" | "postalCode" | "fullAddress" | "email";
type Issue = { field: ShippingField; reason: "required" | "invalid" | "tooLong" };
type ShippingValues = Record<ShippingField, string>;
const limits: Record<ShippingField, number> = {
  label: 100, recipient: 150, phone: 40, country: 100, province: 150,
  city: 150, district: 150, subDistrict: 150, postalCode: 20, fullAddress: 1000, email: 190,
};
const fields = Object.keys(limits) as ShippingField[];
// RegExp constructor keeps Unicode-property validation compatible with the
// backend's ES2016 compile target (the server runtime supports Unicode regex).
const containsLetter = new RegExp("\\p{L}", "u");
const containsAlphanumeric = new RegExp("[\\p{L}\\p{N}]", "u");
const internationalPostalCode = new RegExp("^[\\p{L}\\p{N} -]+$", "u");

export function canonicalCountry(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim().toLowerCase();
  // Normalize historical Indonesia abbreviations; no default country for missing values.
  if (normalized === "id" || normalized === "idn") return "Indonesia";
  return countryLookup.get(normalized) ?? "";
}

function isValidPhone(value: string): boolean {
  if (!/^\+?[0-9 ().-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 17) return false;
  let normalized = digits;
  // Align with existing CRM phone normalization; never infer verification.
  if (!value.startsWith("+")) {
    if (digits.startsWith("00")) normalized = digits.slice(2);
    else if (digits.startsWith("62")) normalized = digits;
    else if (digits.startsWith("0")) normalized = `62${digits.slice(1)}`;
    else if (digits.startsWith("8")) normalized = `62${digits}`;
  }
  return normalized.length >= 8 && normalized.length <= 15;
}

export function validateShippingAddress(
  input: unknown,
  options: { requireLabel?: boolean; validateEmail?: boolean } = {},
): { values: ShippingValues; issues: Issue[] } {
  const raw: Record<string, unknown> = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown> : {};
  const values = Object.fromEntries(fields.map((key) => [
    key, typeof raw[key] === "string" ? (raw[key] as string).trim() : "",
  ])) as ShippingValues;
  const issues: Issue[] = [];
  const add = (field: ShippingField, reason: Issue["reason"]) => {
    if (!issues.some((issue) => issue.field === field)) issues.push({ field, reason });
  };
  const country = canonicalCountry(values.country);
  if (country) values.country = country;
  const required: ShippingField[] = ["recipient", "phone", "country", "city", "fullAddress"];
  if (options.requireLabel) required.unshift("label");
  if (country === "Indonesia") required.push("province", "district", "subDistrict", "postalCode");

  for (const field of fields) {
    if (field === "email" && !options.validateEmail) continue;
    if (field === "label" && !options.requireLabel) continue;
    if (raw[field] != null && typeof raw[field] !== "string") add(field, "invalid");
    else if (required.includes(field) && !values[field]) add(field, "required");
    else if (values[field].length > limits[field]) add(field, "tooLong");
  }

  if (values.country && !country) add("country", "invalid");
  if (values.recipient && !containsLetter.test(values.recipient)) add("recipient", "invalid");
  if (values.phone && !isValidPhone(values.phone)) add("phone", "invalid");
  for (const field of ["label", "province", "city", "district", "subDistrict"] as const) {
    if (values[field] && !containsAlphanumeric.test(values[field])) add(field, "invalid");
  }
  if (values.fullAddress && (values.fullAddress.length < 5 || !containsLetter.test(values.fullAddress))) {
    add("fullAddress", "invalid");
  }
  if (values.postalCode && country === "Indonesia" && !/^\d{5}$/.test(values.postalCode)) add("postalCode", "invalid");
  if (values.postalCode && country !== "Indonesia" && !internationalPostalCode.test(values.postalCode)) add("postalCode", "invalid");
  if (options.validateEmail && values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) add("email", "invalid");
  return { values, issues };
}

export function validateCheckoutAddress(form: unknown) {
  const raw = form && typeof form === "object" && !Array.isArray(form)
    ? form as Record<string, unknown> : {};
  return validateShippingAddress({
    recipient: raw.fullName, phone: raw.phone, country: raw.country, province: raw.province,
    city: raw.city, district: raw.district, subDistrict: raw.subDistrict,
    postalCode: raw.postalCode, fullAddress: raw.address, email: raw.email,
  }, { validateEmail: true });
}

const labels: Record<ShippingField, [string, string]> = {
  label: ["Label alamat", "Address label"],
  recipient: ["Nama penerima", "Recipient name"], phone: ["Nomor telepon", "Phone number"],
  country: ["Negara", "Country"], province: ["Provinsi", "Province/state"],
  city: ["Kota/kabupaten", "City"], district: ["Kecamatan", "District"],
  subDistrict: ["Desa/kelurahan", "Village/subdistrict"],
  postalCode: ["Kode pos", "Postal code"], fullAddress: ["Alamat lengkap", "Full address"],
  email: ["Email", "Email"],
};

export function shippingAddressIssueMessage(issues: readonly Issue[], locale = "id"): string {
  const en = locale === "en";
  return issues.map(({ field, reason }) => {
    const label = labels[field][en ? 1 : 0];
    if (reason === "required") return en ? `${label} is required` : `${label} wajib diisi`;
    if (reason === "tooLong") return en ? `${label} is too long` : `${label} terlalu panjang`;
    if (field === "postalCode") return en ? "Invalid postal code (Indonesia: 5 digits)" : "Kode pos tidak valid (Indonesia: 5 digit)";
    if (field === "phone") return en ? "Invalid phone number" : "Nomor telepon tidak valid";
    if (field === "fullAddress") return en ? "Enter a usable street/building address" : "Isi detail jalan, nomor rumah atau bangunan";
    return en ? `${label} is invalid` : `${label} tidak valid`;
  }).join("; ");
}
