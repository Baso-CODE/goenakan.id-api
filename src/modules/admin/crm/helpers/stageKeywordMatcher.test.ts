import {
  findBestMatchingTargetStage,
  matchesStageKeyword,
  normalizeKeywords,
} from "./stageKeywordMatcher";

describe("stageKeywordMatcher", () => {
  const statuses = [
    { id: "1", key: "NEW", label: "Lead Baru", orderIndex: 1, isDefault: true, isWon: false, isLost: false, keywords: [] },
    { id: "2", key: "MINTA_HARGA", label: "Tanya Harga", orderIndex: 2, isDefault: false, isWon: false, isLost: false, keywords: ["harga", "pricelist", "penawaran"] },
    { id: "3", key: "MINTA_SAMPEL", label: "Minta Sampel", orderIndex: 3, isDefault: false, isWon: false, isLost: false, keywords: ["minta sampel", "sample kain"] },
    { id: "4", key: "WON", label: "Deal / SPK Terbit", orderIndex: 4, isDefault: false, isWon: true, isLost: false, keywords: ["deal"] },
    { id: "5", key: "IN_PRODUCTION", label: "Dalam Produksi", orderIndex: 5, isDefault: false, isWon: false, isLost: false, keywords: ["produksi"] },
    { id: "6", key: "CLOSED", label: "Selesai", orderIndex: 6, isDefault: false, isWon: false, isLost: false, keywords: [] },
  ];

  it("normalizeKeywords harus melakukan trim, lowercase, menghapus kosong, dan deduplikasi", () => {
    expect(normalizeKeywords([" Harga ", "harga", "", "  Minta Sampel ", null as any])).toEqual([
      "harga",
      "minta sampel",
    ]);
  });

  it("matchesStageKeyword harus mencocokkan batas kata/frasa secara case-insensitive", () => {
    expect(matchesStageKeyword("Halo kak, minta harga kaos dong", "harga")).toBe(true);
    expect(matchesStageKeyword("Kami sangat menghargai bantuan admin", "harga")).toBe(false);
    expect(matchesStageKeyword("Bisa kirim Sample Kain dulu?", "sample kain")).toBe(true);
  });

  it("harus memilih stage maju dengan orderIndex tertinggi saat cocok beberapa keyword sekaligus", () => {
    const res = findBestMatchingTargetStage({
      text: "Kak mau tanya harga sekalian minta sampel kaos",
      currentStatusKey: "NEW",
      statuses,
    });
    expect(res?.targetStatus.key).toBe("MINTA_SAMPEL");
    expect(res?.matchedKeyword).toBe("minta sampel");
  });

  it("harus menolak pindah mundur jika lead sudah di stage lebih tinggi (forward-only)", () => {
    const res = findBestMatchingTargetStage({
      text: "Boleh kirim ulang pricelist?",
      currentStatusKey: "MINTA_SAMPEL",
      statuses,
    });
    expect(res).toBeNull();
  });

  it("harus mengunci dan menolak pindah jika lead sudah berada di stage ERP/Won/Locked", () => {
    expect(
      findBestMatchingTargetStage({
        text: "Mau minta sampel dan harga baru",
        currentStatusKey: "IN_PRODUCTION",
        statuses,
      }),
    ).toBeNull();

    expect(
      findBestMatchingTargetStage({
        text: "Mau minta sampel",
        currentStatusKey: "WON",
        statuses,
      }),
    ).toBeNull();
  });
});
