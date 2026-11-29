export interface StageStatusWithKeywords {
  id: string;
  key: string;
  label: string;
  orderIndex: number;
  isDefault?: boolean;
  isWon?: boolean;
  isLost?: boolean;
  keywords?: unknown;
}

export interface StageKeywordMatchResult<T extends StageStatusWithKeywords> {
  targetStatus: T;
  matchedKeyword: string;
}

const LOCKED_STAGE_KEYS = new Set([
  "WON",
  "IN_PRODUCTION",
  "SHIPPED",
  "CLOSED",
  "LOST",
]);

export function normalizeKeywords(raw: unknown): string[] {
  let items: unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      items = Array.isArray(parsed) ? parsed : raw.split(",");
    } catch {
      items = raw.split(",");
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of items) {
    if (typeof entry !== "string") continue;
    const cleaned = entry.trim().toLowerCase().replace(/\s+/g, " ");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchesStageKeyword(text: string, keyword: string): boolean {
  const cleanText = String(text || "").trim();
  const cleanKeyword = String(keyword || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleanText || !cleanKeyword) return false;

  const pattern = escapeRegex(cleanKeyword).replace(/\s+/g, "\\s+");
  const regex = new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, "i");
  return regex.test(cleanText);
}

export function isLockedStage(status?: StageStatusWithKeywords | null): boolean {
  if (!status) return false;
  return Boolean(
    status.isWon ||
      status.isLost ||
      LOCKED_STAGE_KEYS.has(String(status.key || "").toUpperCase()),
  );
}

/**
 * Evaluates incoming customer message text against configured stage keywords.
 * Guardrails:
 * - Skips if current status is locked/ERP-owned (WON, IN_PRODUCTION, SHIPPED, CLOSED, LOST, isWon, isLost).
 * - Never auto-moves into a locked/ERP-owned stage via keywords.
 * - Strictly forward-only (candidate.orderIndex > currentStatus.orderIndex).
 * - Picks the matched stage with highest orderIndex.
 */
export function findBestMatchingTargetStage<T extends StageStatusWithKeywords>(params: {
  text?: string | null;
  currentStatusKey: string;
  statuses: T[];
}): StageKeywordMatchResult<T> | null {
  const text = String(params.text || "").trim();
  if (!text || !Array.isArray(params.statuses) || params.statuses.length === 0) {
    return null;
  }

  const ordered = [...params.statuses].sort((a, b) => a.orderIndex - b.orderIndex);
  const currentStatus = ordered.find((s) => s.key === params.currentStatusKey);

  if (isLockedStage(currentStatus)) {
    return null;
  }

  const currentOrder = currentStatus ? currentStatus.orderIndex : 0;

  let best: StageKeywordMatchResult<T> | null = null;
  for (const candidate of ordered) {
    if (candidate.orderIndex <= currentOrder) continue;
    if (isLockedStage(candidate)) continue;

    const keywords = normalizeKeywords(candidate.keywords);
    if (keywords.length === 0) continue;

    for (const kw of keywords) {
      if (matchesStageKeyword(text, kw)) {
        best = { targetStatus: candidate, matchedKeyword: kw };
        break;
      }
    }
  }

  return best;
}
