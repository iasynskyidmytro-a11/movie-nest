// Backfills Person + PersonCredit for MediaItem rows that have no
// PersonCredit row yet, through syncPeopleCreditsForMediaItem (the live
// ingestion path). Sequential, to go easy on TMDB and DB locks; one bad TMDB
// response fails only its title. Re-runs are safe: titles with credits are
// skipped, and the sync is idempotent (PersonCredit.tmdbCreditId is unique).

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { getMovieDetails, getTVDetails } from '../lib/tmdb';
import { syncPeopleCreditsForMediaItem } from '../lib/media-item-service';
import type { TmdbMovieDetails, TmdbTVDetails } from '../types/tmdb';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

type MediaTypeKey = 'movie' | 'tv';

async function hasAnyCredits(tmdbId: number, mediaType: string): Promise<boolean> {
  const row = await prisma.personCredit.findFirst({
    where:  { mediaId: tmdbId, mediaType },
    select: { id: true },
  });
  return row != null;
}

async function fetchTmdbDetails(
  tmdbId: number,
  mediaType: MediaTypeKey,
): Promise<TmdbMovieDetails | TmdbTVDetails> {
  return mediaType === 'tv' ? getTVDetails(tmdbId) : getMovieDetails(tmdbId);
}

async function main() {
  const items = await prisma.mediaItem.findMany({
    orderBy: { createdAt: 'asc' },
    select:  { id: true, tmdbId: true, mediaType: true, title: true, releaseDate: true, posterPath: true },
  });

  console.log(`Found ${items.length} MediaItem rows`);

  let processed = 0;
  let skipped = 0;
  let synced = 0;
  let failed = 0;
  const failures: Array<{ tmdbId: number; mediaType: string; title: string; error: string }> = [];

  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    const tag = `[${i + 1}/${items.length}] tmdb-${m.tmdbId} ${m.mediaType} "${m.title}"`;

    if (m.mediaType !== 'movie' && m.mediaType !== 'tv') {
      console.log(`${tag} — unexpected mediaType, skipping`);
      skipped++;
      continue;
    }

    try {
      if (await hasAnyCredits(m.tmdbId, m.mediaType)) {
        skipped++;
        // Quiet skip line every 25 items; otherwise too verbose for big libs.
        if ((i + 1) % 25 === 0) {
          console.log(`${tag} — already has credits (running totals: skipped=${skipped} synced=${synced} failed=${failed})`);
        }
        continue;
      }

      const details = await fetchTmdbDetails(m.tmdbId, m.mediaType as MediaTypeKey);

      // Re-fetch the full MediaItem record so the helper has the same shape
      // it gets from getOrCreateMediaItem (it uses the Prisma type). Cheap
      // single-row read; keeps the call site type-clean.
      const fullMedia = await prisma.mediaItem.findUnique({ where: { id: m.id } });
      if (!fullMedia) {
        console.log(`${tag} — MediaItem disappeared mid-run, skipping`);
        skipped++;
        continue;
      }

      await syncPeopleCreditsForMediaItem(fullMedia, details);

      const after = await prisma.personCredit.count({
        where: { mediaId: m.tmdbId, mediaType: m.mediaType },
      });
      console.log(`${tag} — synced (${after} credits)`);
      synced++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`${tag} — FAILED: ${msg}`);
      failures.push({ tmdbId: m.tmdbId, mediaType: m.mediaType, title: m.title, error: msg });
      failed++;
    } finally {
      processed++;
    }
  }

  console.log('');
  console.log('='.repeat(70));
  console.log('BACKFILL SUMMARY');
  console.log('='.repeat(70));
  console.log(`Total MediaItem:    ${items.length}`);
  console.log(`Processed:          ${processed}`);
  console.log(`Skipped (existing): ${skipped}`);
  console.log(`Synced:             ${synced}`);
  console.log(`Failed:             ${failed}`);

  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const f of failures) {
      console.log(`  tmdb-${f.tmdbId} ${f.mediaType} "${f.title}" — ${f.error}`);
    }
  }

  // Coverage check — MediaItem rows that now have at least one PersonCredit.
  const [{ covered }] = await prisma.$queryRaw<Array<{ covered: bigint }>>`
    SELECT COUNT(DISTINCT (mi."tmdbId", mi."mediaType"))::bigint AS covered
    FROM "MediaItem" mi
    JOIN "PersonCredit" pc
      ON pc."mediaId" = mi."tmdbId" AND pc."mediaType" = mi."mediaType"
  `;
  console.log(`\nMediaItem rows with ≥1 PersonCredit: ${covered} / ${items.length}`);

  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
