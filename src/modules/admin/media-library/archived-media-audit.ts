import 'reflect-metadata';
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { container } from 'tsyringe';
import { PrismaService } from '../../prisma/prisma.service';
import { inspectMediaUsage } from './media-usage';

async function main() {
  const [filename, cursor = '-', size = '5', ...rest] = process.argv.slice(2);
  if (!filename || rest.length || !/^\d+$/.test(size) || Number(size) < 1 || Number(size) > 10 ||
      (cursor !== '-' && !/^[a-f0-9-]{36}$/i.test(cursor))) throw new Error('Usage: archived-media-audit.ts report.json [lastAssetId or -] [1-10]');
  const prisma = container.resolve(PrismaService);
  try {
    const limit = Number(size);
    const rows = await prisma.mediaAsset.findMany({ where: { archivedAt: { not: null }, ...(cursor === '-' ? {} : { id: { gt: cursor } }) }, select: { id: true }, orderBy: { id: 'asc' }, take: limit + 1 });
    const results: Awaited<ReturnType<typeof inspectMediaUsage>>[] = [];
    for (const row of rows.slice(0,limit)) {
      if (results.length) await new Promise(resolve => setTimeout(resolve, 2200));
      results.push(await inspectMediaUsage(prisma, row.id));
    }
    const nextCursor = rows.length > limit ? rows[limit-1].id : null;
    const report = { createdAt: new Date().toISOString(), nextCursor, readOnly: true, physicalDeletionAllowed: false, results };
    writeFileSync(filename, JSON.stringify(report,null,2)+'\n', { flag:'wx', mode:0o600 });
    console.log(JSON.stringify({ report:filename, scanned:results.length, candidates:results.filter(r=>r.orphanCandidate).length, incomplete:results.filter(r=>!r.complete).length, nextCursor, dbWrites:0, cloudinaryWrites:0 }));
    if (results.some(r=>!r.complete)) process.exitCode=2;
  } finally { await prisma.$disconnect(); }
}
void main().catch(err => { console.error('[ML7] Audit failed:', err instanceof Error ? err.message : 'Unknown error'); process.exitCode=1; });
