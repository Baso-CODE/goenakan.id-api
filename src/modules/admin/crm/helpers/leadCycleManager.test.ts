import { shouldOpenNewCycle } from "./leadCycleManager";

describe("leadCycleManager - 30 day repeat cycle", () => {
  const base = new Date("2026-10-01T10:00:00Z");

  it("opens new cycle when no active cycle exists", () => {
    expect(shouldOpenNewCycle(null, base)).toBe(true);
  });

  it("keeps existing cycle at 30 days or less", () => {
    const day30 = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000);
    expect(shouldOpenNewCycle({ lastActivityAt: base }, day30)).toBe(false);
  });

  it("opens new cycle strictly after 30 days", () => {
    const day31 = new Date(base.getTime() + 31 * 24 * 60 * 60 * 1000);
    expect(shouldOpenNewCycle({ lastActivityAt: base }, day31)).toBe(true);
  });
});
