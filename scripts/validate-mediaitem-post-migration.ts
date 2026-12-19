// Read-only post-migration validation for MediaItem + UserMedia.
// SELECT-only — no inserts, updates, or deletes. Safe to run on any DB.
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

type Issue = { check: string; severity: 'fail' | 'warn'; detail: string };
const issues: Issue[] = [];
const fail = (check: string, detail: string) => issues.push({ check, severity: 'fail', detail });
const warn = (check: string, detail: string) => issues.push({ check, severity: 'warn', detail });

async function main() {
  console.log('='.repeat(70));
  console.log('Post-migration validation — MediaItem + UserMedia (read-only)');
  console.log('='.repeat(70));

  // ── 1. TOTALS ──────────────────────────────────────────────────────────────
  const [totals] = await prisma.$queryRaw<Array<{ media_items: bigint; user_media: bigint; users: bigint }>>`
    SELECT
      (SELECT COUNT(*)::bigint FROM "MediaItem") AS media_items,
      (SELECT COUNT(*)::bigint FROM "UserMedia") AS user_media,
      (SELECT COUNT(*)::bigint FROM "User")      AS users
  `;
  console.log('\n[1] TOTALS');
  console.log(`    Users:      ${totals.users}`);
  console.log(`    MediaItem:  ${totals.media_items}`);
  console.log(`    UserMedia:  ${totals.user_media}`);

  // ── 2. INDEX INVENTORY ─────────────────────────────────────────────────────
  const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'MediaItem'
    ORDER BY indexname
  `;
  console.log('\n[2] INDEX INVENTORY (MediaItem)');
  for (const ix of indexes) console.log(`    ${ix.indexname}`);

  const hasOldUnique = indexes.some((i) => i.indexname === 'MediaItem_tmdbId_key');
  const hasNewUnique = indexes.some(
    (i) => i.indexname === 'MediaItem_tmdbId_mediaType_key' && i.indexdef.includes('UNIQUE'),
  );
  if (hasOldUnique) fail('index', 'legacy MediaItem_tmdbId_key still exists');
  if (!hasNewUnique) fail('index', 'composite MediaItem_tmdbId_mediaType_key missing or not UNIQUE');

  // ── 3. DUPLICATE (tmdbId, mediaType) ───────────────────────────────────────
  const dupes = await prisma.$queryRaw<Array<{ tmdbId: number; mediaType: string; cnt: bigint }>>`
    SELECT "tmdbId", "mediaType", COUNT(*)::bigint AS cnt
    FROM "MediaItem"
    GROUP BY 1, 2
    HAVING COUNT(*) > 1
  `;
  console.log('\n[3] DUPLICATE (tmdbId, mediaType) PAIRS');
  if (dupes.length === 0) {
    console.log('    OK — none');
  } else {
    fail('duplicates', `${dupes.length} duplicate (tmdbId, mediaType) pair(s)`);
    for (const d of dupes) console.log(`    tmdbId=${d.tmdbId} mediaType=${d.mediaType} count=${d.cnt}`);
  }

  // ── 4. ORPHAN UserMedia ────────────────────────────────────────────────────
  const [orphan] = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*)::bigint AS cnt
    FROM "UserMedia" um
    LEFT JOIN "MediaItem" mi ON mi.id = um."mediaItemId"
    WHERE mi.id IS NULL
  `;
  console.log('\n[4] ORPHAN UserMedia ROWS (missing mediaItemId)');
  if (orphan.cnt === 0n) {
    console.log('    OK — none');
  } else {
    fail('orphans', `${orphan.cnt} UserMedia rows reference non-existent MediaItem`);
  }

  // ── 5. MEDIA TYPE DISTRIBUTION ─────────────────────────────────────────────
  const types = await prisma.$queryRaw<Array<{ mediaType: string | null; cnt: bigint }>>`
    SELECT "mediaType", COUNT(*)::bigint AS cnt
    FROM "MediaItem"
    GROUP BY 1
    ORDER BY 1
  `;
  console.log('\n[5] MEDIA TYPE DISTRIBUTION');
  const allowed = new Set(['movie', 'tv']);
  for (const r of types) {
    const tag = r.mediaType == null
      ? 'NULL — INVALID'
      : allowed.has(r.mediaType)
        ? 'OK'
        : 'UNEXPECTED';
    console.log(`    ${r.mediaType ?? '<NULL>'}: ${r.cnt} (${tag})`);
    if (r.mediaType == null) fail('mediaType', `${r.cnt} MediaItem row(s) have NULL mediaType`);
    else if (!allowed.has(r.mediaType)) fail('mediaType', `${r.cnt} MediaItem row(s) have unexpected mediaType="${r.mediaType}"`);
  }

  // ── 6. MISSING IMPORTANT FIELDS ────────────────────────────────────────────
  const [missing] = await prisma.$queryRaw<Array<{
    null_title: bigint; empty_title: bigint;
    null_tmdbid: bigint; null_mediatype: bigint; bad_tmdbid: bigint;
  }>>`
    SELECT
      SUM(CASE WHEN "title" IS NULL                   THEN 1 ELSE 0 END)::bigint AS null_title,
      SUM(CASE WHEN "title" = ''                      THEN 1 ELSE 0 END)::bigint AS empty_title,
      SUM(CASE WHEN "tmdbId" IS NULL                  THEN 1 ELSE 0 END)::bigint AS null_tmdbid,
      SUM(CASE WHEN "mediaType" IS NULL               THEN 1 ELSE 0 END)::bigint AS null_mediatype,
      SUM(CASE WHEN "tmdbId" IS NOT NULL AND "tmdbId" <= 0 THEN 1 ELSE 0 END)::bigint AS bad_tmdbid
    FROM "MediaItem"
  `;
  console.log('\n[6] MISSING / INVALID CORE FIELDS');
  console.log(`    title NULL:        ${missing.null_title}`);
  console.log(`    title empty:       ${missing.empty_title}`);
  console.log(`    tmdbId NULL:       ${missing.null_tmdbid}`);
  console.log(`    mediaType NULL:    ${missing.null_mediatype}`);
  console.log(`    tmdbId <= 0:       ${missing.bad_tmdbid}`);
  if (missing.null_title  > 0n) fail('fields', `${missing.null_title} MediaItem rows have NULL title`);
  if (missing.empty_title > 0n) warn('fields', `${missing.empty_title} MediaItem rows have empty title`);
  if (missing.null_tmdbid > 0n) fail('fields', `${missing.null_tmdbid} MediaItem rows have NULL tmdbId`);
  if (missing.null_mediatype > 0n) fail('fields', `${missing.null_mediatype} MediaItem rows have NULL mediaType`);
  if (missing.bad_tmdbid > 0n) fail('fields', `${missing.bad_tmdbid} MediaItem rows have non-positive tmdbId`);

  // ── 7. CROSS-TYPE TMDB IDS (movie+tv share id) ─────────────────────────────
  const crossings = await prisma.$queryRaw<Array<{ tmdbId: number; types: string[] }>>`
    SELECT "tmdbId", array_agg(DISTINCT "mediaType") AS types
    FROM "MediaItem"
    GROUP BY "tmdbId"
    HAVING COUNT(DISTINCT "mediaType") > 1
  `;
  console.log('\n[7] tmdbId VALUES PRESENT AS BOTH movie AND tv');
  console.log(`    Crossing tmdbIds: ${crossings.length}`);
  for (const c of crossings.slice(0, 10)) console.log(`    tmdbId=${c.tmdbId} types=[${c.types.join(', ')}]`);
  if (crossings.length > 0) {
    warn(
      'cross-type',
      `${crossings.length} tmdbId(s) exist as both movie and tv — these are the rows that legacy /api/movies/tmdb-{id} would resolve ambiguously without ?mediaType`,
    );
  }

  // ── 8. UserMedia → MediaItem JOIN COMPATIBILITY ────────────────────────────
  const [join] = await prisma.$queryRaw<Array<{ um_total: bigint; joined_ok: bigint; distinct_users: bigint; distinct_items: bigint }>>`
    SELECT
      COUNT(*)::bigint                                       AS um_total,
      COUNT(mi.id)::bigint                                   AS joined_ok,
      COUNT(DISTINCT um."userId")::bigint                    AS distinct_users,
      COUNT(DISTINCT um."mediaItemId")::bigint               AS distinct_items
    FROM "UserMedia" um
    LEFT JOIN "MediaItem" mi ON mi.id = um."mediaItemId"
  `;
  console.log('\n[8] UserMedia → MediaItem JOIN');
  console.log(`    UserMedia rows:           ${join.um_total}`);
  console.log(`    Joined to a MediaItem:    ${join.joined_ok}`);
  console.log(`    Distinct users w/ media:  ${join.distinct_users}`);
  console.log(`    Distinct media items:     ${join.distinct_items}`);
  if (join.um_total !== join.joined_ok) {
    fail('join', `${join.um_total - join.joined_ok} UserMedia rows fail to join MediaItem`);
  }

  // ── 9. UserMedia ROWS BY MEDIATYPE ─────────────────────────────────────────
  const umByType = await prisma.$queryRaw<Array<{ mediaType: string | null; cnt: bigint }>>`
    SELECT mi."mediaType", COUNT(*)::bigint AS cnt
    FROM "UserMedia" um
    JOIN "MediaItem" mi ON mi.id = um."mediaItemId"
    GROUP BY 1
    ORDER BY 1
  `;
  console.log('\n[9] UserMedia BY mediaType');
  for (const r of umByType) console.log(`    ${r.mediaType ?? '<NULL>'}: ${r.cnt}`);

  // ── 10. DUPLICATE (userId, mediaItemId) — must be 0 (already unique) ───────
  const umDupes = await prisma.$queryRaw<Array<{ userId: string; mediaItemId: string; cnt: bigint }>>`
    SELECT "userId", "mediaItemId", COUNT(*)::bigint AS cnt
    FROM "UserMedia"
    GROUP BY 1, 2
    HAVING COUNT(*) > 1
  `;
  console.log('\n[10] DUPLICATE (userId, mediaItemId)');
  if (umDupes.length === 0) console.log('    OK — none');
  else {
    fail('um-duplicates', `${umDupes.length} duplicate (userId, mediaItemId) pair(s)`);
    for (const d of umDupes) console.log(`    userId=${d.userId} mediaItemId=${d.mediaItemId} count=${d.cnt}`);
  }

  // ── 11. SAMPLE LOOKUPS via composite key (read-only) ───────────────────────
  console.log('\n[11] SAMPLE COMPOSITE-KEY LOOKUPS');
  const sample = await prisma.mediaItem.findMany({
    take: 5,
    orderBy: { createdAt: 'asc' },
    select: { id: true, tmdbId: true, mediaType: true, title: true },
  });
  for (const s of sample) {
    const found = await prisma.mediaItem.findUnique({
      where: { tmdbId_mediaType: { tmdbId: s.tmdbId, mediaType: s.mediaType } },
      select: { id: true },
    });
    const ok = found?.id === s.id;
    console.log(`    [${ok ? 'OK' : 'FAIL'}] tmdbId=${s.tmdbId} type=${s.mediaType} "${s.title}"`);
    if (!ok) fail('composite-lookup', `findUnique(tmdbId_mediaType) did not return the seeded row for tmdbId=${s.tmdbId}`);
  }

  // ── 12. SAMPLE UserMedia → MediaItem LOAD (replicates GET /api/movies) ─────
  console.log('\n[12] SAMPLE GET /api/movies-style JOIN (read-only)');
  const userIdRow = await prisma.userMedia.findFirst({ select: { userId: true } });
  if (userIdRow) {
    const list = await prisma.userMedia.findMany({
      where:   { userId: userIdRow.userId },
      include: { mediaItem: true },
      take:    5,
      orderBy: { createdAt: 'desc' },
    });
    console.log(`    Loaded ${list.length} row(s) for userId=${userIdRow.userId}`);
    let bad = 0;
    for (const um of list) {
      if (!um.mediaItem) { bad++; continue; }
      const m = um.mediaItem;
      const okShape = typeof m.tmdbId === 'number' && (m.mediaType === 'movie' || m.mediaType === 'tv') && typeof m.title === 'string' && m.title.length > 0;
      console.log(`      [${okShape ? 'OK' : 'BAD'}] tmdb-${m.tmdbId} type=${m.mediaType} title="${m.title}"`);
      if (!okShape) bad++;
    }
    if (bad > 0) fail('list-shape', `${bad} sample UserMedia rows had missing/invalid MediaItem fields`);
  } else {
    console.log('    (no UserMedia rows present — nothing to sample)');
  }

  // ── 13. SAMPLE PREVIEW PATH (replicates GET /api/media/[mediaType]/[tmdbId]) ─
  console.log('\n[13] SAMPLE PREVIEW PATH — composite findUnique → formatMediaItem');
  const previewSamples = await prisma.mediaItem.findMany({
    where:   { posterPath: { not: null } },
    take:    3,
    orderBy: { createdAt: 'desc' },
    select:  { tmdbId: true, mediaType: true, title: true, posterPath: true },
  });
  for (const p of previewSamples) {
    const row = await prisma.mediaItem.findUnique({
      where: { tmdbId_mediaType: { tmdbId: p.tmdbId, mediaType: p.mediaType } },
    });
    const ok = !!row && row.tmdbId === p.tmdbId && row.mediaType === p.mediaType;
    console.log(`    [${ok ? 'OK' : 'FAIL'}] preview ${p.mediaType}/${p.tmdbId} "${p.title}"`);
    if (!ok) fail('preview', `preview composite lookup failed for ${p.mediaType}/${p.tmdbId}`);
  }

  // ── SUMMARY ────────────────────────────────────────────────────────────────
  console.log('\n' + '='.repeat(70));
  if (issues.length === 0) {
    console.log('RESULT: PASS — all consistency checks clean.');
  } else {
    const fails = issues.filter((i) => i.severity === 'fail');
    const warns = issues.filter((i) => i.severity === 'warn');
    console.log(`RESULT: ${fails.length === 0 ? 'PASS (with warnings)' : 'FAIL'} — ${fails.length} fail, ${warns.length} warn`);
    for (const i of issues) console.log(`  [${i.severity.toUpperCase()}] ${i.check}: ${i.detail}`);
  }
  console.log('='.repeat(70));

  await prisma.$disconnect();
  process.exit(issues.some((i) => i.severity === 'fail') ? 1 : 0);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
