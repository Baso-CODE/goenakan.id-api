import { Prisma } from '@prisma/client';
import { ApiError } from '../../../utils/api-error';
import type { PrismaService } from '../../prisma/prisma.service';
import { USAGE_SOURCES } from './usage-sources';
import { referenceNeedles, usageSummary, MATCH_LIMIT, type UsageMatch } from './usage-policy';
import { editorialUsageRecords } from './usage-records';

// SQL identifiers originate only from the schema-derived, checked-in registry.
function identifier(value: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error('Invalid usage registry identifier');
  return Prisma.raw('`' + value + '`');
}
let scanning = false;
let nextAllowedAt = 0;
const MAX_SCAN_MS = 15000; // Stop starting new source scans after the budget. Not a DB query timeout.
export async function inspectMediaUsage(prisma: PrismaService, id: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw new ApiError('Invalid MediaAsset ID', 400);
  if (scanning || Date.now() < nextAllowedAt) throw new ApiError('Another usage scan is running or cooling down. Try again shortly.', 429);
  scanning = true;
  try {
    const asset = await prisma.mediaAsset.findUnique({ where: { id }, select: { id: true, url: true, publicId: true, archivedAt: true } });
    if (!asset) throw new ApiError('Media asset not found', 404);
    const needles = referenceNeedles(asset);
    if (!asset.publicId || !asset.url || !needles.length) throw new ApiError('Incomplete asset identity', 409);
    const matches: UsageMatch[] = [];
    let scanned = 0;
    const start = Date.now();
    for (const source of USAGE_SOURCES) {
      if (Date.now() - start >= MAX_SCAN_MS) break;
      const predicates: Prisma.Sql[] = [];
      for (const field of source.fields) {
        const col = identifier(field.column);
        // All fields are String or Json in the installer-verified schema.
        const value = Prisma.sql`LOWER(CAST(${col} AS CHAR))`;
        if (field.mode === 'assetId') {
          predicates.push(Prisma.sql`${value} = ${asset.id.toLowerCase()}`);
        } else {
          if (field.mode === 'publicId') {
            predicates.push(Prisma.sql`${value} = ${asset.publicId.toLowerCase()}`);
            predicates.push(Prisma.sql`${value} = ${(asset.publicId.split('/').pop() ?? '').toLowerCase()}`);
          }
          for (const needle of needles) predicates.push(Prisma.sql`LOCATE(${needle}, ${value}) > 0`);
        }
      }
      // Only counts leave the database. No customer, item IDs or HTML/JSON values are returned.
      try {
        const result = await prisma.$queryRaw<{ total: bigint | number | string }[]>(Prisma.sql`
          SELECT COUNT(*) AS total FROM (
            SELECT 1 FROM ${identifier(source.table)}
            WHERE ${Prisma.join(predicates, ' OR ')} LIMIT ${MATCH_LIMIT + 1}
          ) AS matched_rows`);
        const n = Number(result[0]?.total);
        if (!Number.isSafeInteger(n) || n < 0 || n > MATCH_LIMIT + 1) throw new Error('Unexpected usage count');
        if (n) {
          const match: UsageMatch = { model: source.model, records: Math.min(n, MATCH_LIMIT), capped: n > MATCH_LIMIT };
          if (Date.now() - start < MAX_SCAN_MS) {
            try { match.details = await editorialUsageRecords(prisma, source.model, identifier(source.table), predicates); }
            catch { match.detailsUnavailable = true; }
          } else { match.detailsUnavailable = true; }
          matches.push(match);
        }
        scanned++;
      } catch {
        // Never turn a database/schema failure into a zero-reference result.
        break;
      }
    }
    return usageSummary(asset, matches, scanned, USAGE_SOURCES.length);
  } finally {
    scanning = false;
    nextAllowedAt = Date.now() + 2000;
  }
}
