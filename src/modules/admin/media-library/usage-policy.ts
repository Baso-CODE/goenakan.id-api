export type AssetIdentity = { id: string; url: string; publicId: string; archivedAt: Date | null };
import type { UsageRecord } from "./usage-records";
export type UsageMatch = { model: string; records: number; capped: boolean; details?: UsageRecord[]; detailsUnavailable?: boolean };
export const MATCH_LIMIT = 100;

// Literal needles, not LIKE patterns. Include common URL and JSON encodings.
export function referenceNeedles(asset: AssetIdentity): string[] {
  const name = asset.publicId.split('/').pop() ?? '';
  const values = [asset.id, asset.url, asset.publicId.includes('/') || name.length >= 8 ? asset.publicId : '',
    name ? `/${name}.` : '', name ? `/${name}?` : '', name ? `/${name}/` : '',
    name.length >= 8 ? name : ''];
  if (asset.publicId && (asset.publicId.includes('/') || name.length >= 8)) {
    const encoded = asset.publicId.split('/').map(encodeURIComponent).join('/');
    values.push(encoded, encodeURIComponent(asset.publicId));
  }
  return [...new Set(values.filter(Boolean).flatMap(v => [v, v.replace(/\//g, '\\/'), JSON.stringify(v).slice(1,-1)]).map(v => v.toLowerCase()))];
}
export function usageSummary(asset: AssetIdentity, matches: UsageMatch[], scanned: number, expected: number) {
  const complete = scanned === expected;
  const matchingRecords = matches.reduce((sum, m) => sum + m.records, 0);
  return {
    assetId: asset.id,
    archived: Boolean(asset.archivedAt),
    scannedAt: new Date().toISOString(),
    scannedSources: scanned,
    expectedSources: expected,
    complete,
    status: !complete ? 'INCOMPLETE' : matchingRecords ? 'REFERENCES_DETECTED' : 'NO_REFERENCES_DETECTED',
    matchingRecords,
    countIsLowerBound: !complete || matches.some(m => m.capped),
    matches,
    orphanCandidate: complete && matchingRecords === 0 && Boolean(asset.archivedAt),
    physicalDeletionAllowed: false as const,
  };
}
