import { resolvePhoneCountry } from "./phoneCountryResolver";

describe("phoneCountryResolver", () => {
  it("resolves 62 prefix as Domestic ID", () => {
    expect(resolvePhoneCountry("6281234567890")).toEqual({
      countryCode: "ID",
      countryName: "Indonesia",
      isDomestic: true,
    });
  });

  it("resolves international prefixes", () => {
    expect(resolvePhoneCountry("6591234567")).toEqual({
      countryCode: "SG",
      countryName: "Singapore",
      isDomestic: false,
    });
    expect(resolvePhoneCountry("60123456789")).toEqual({
      countryCode: "MY",
      countryName: "Malaysia",
      isDomestic: false,
    });
  });
});
