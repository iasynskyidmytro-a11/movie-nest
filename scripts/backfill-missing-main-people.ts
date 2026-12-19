// Follow-up to scripts/backfill-people-credits.ts, which skips any title with
// at least one PersonCredit row - so a title whose guest-actor credits came
// first (e.g. "The X-Files") can still lack its main cast.
//
// Re-runs syncPeopleCreditsForMediaItem only for titles where a name in
// MediaItem.actors / director / writer has no PersonCredit + Person pair.
// The sync is idempotent (PersonCredit.tmdbCreditId is unique), so a title
// that already has some credits gets no duplicates.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { getMovieDetails, getTVDetails } from '../lib/tmdb';
import { syncPeopleCreditsForMediaItem } from '../lib/media-item-service';
import { splitPeopleNames } from '../lib/people-names';
import type { TmdbMovieDetails, TmdbTVDetails } from '../types/tmdb';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

type MediaTypeKey = 'movie' | 'tv';

// Names in MediaItem.{actors,director,writer} that never resolve to a
// PersonCredit row: TMDb renames (Beckham), creators missing from current
// crew lists (Joseph Barbera), roles outside the cast slice the sync picks,
// aggregate_credits spellings. Skipping them avoids a useless TMDb refetch
// on every run; new mismatches still sync and show under "still missing
// after sync". Keys: `${mediaType}:${tmdbId}`.
const KNOWN_UNRESOLVED_PEOPLE: Record<string, string[]> = {
  'movie:310307': ['B. J. Novak'],
  'movie:91314':  ['Nicola Peltz Beckham'],
  'tv:82557':     ['Jerzy Julian Hoffman'],
  'tv:92371':     ['Nick White', 'Brian Burstein', 'Yoshi Stone (head writer)'],
  'tv:105248':    ['Rafal Jaki'],
  'tv:62476':     ['Eric Rochant'],
  'tv:217288':    ['Joseph Barbera'],
  'tv:18197':     ['Tom Holland'],
};

function ignoredNamesFor(tmdbId: number, mediaType: string): Set<string> {
  const key = `${mediaType}:${tmdbId}`;
  const list = KNOWN_UNRESOLVED_PEOPLE[key] ?? [];
  return new Set(list.map((n) => n.trim().toLowerCase()));
}

// Returns the canonical names this MediaItem should have backed by
// PersonCredit, derived from the same TMDb-sourced strings the UI uses.
function expectedNames(item: {
  director: string | null;
  writer: string | null;
  actors: string | null;
}): string[] {
  const set = new Set<string>();
  for (const n of splitPeopleNames(item.actors))   set.add(n);
  for (const n of splitPeopleNames(item.director)) set.add(n);
  for (const n of splitPeopleNames(item.writer))   set.add(n);
  return Array.from(set);
}

// Names from `expected` that aren't already present in PersonCredit + Person
// for this (mediaId, mediaType). Match is case-insensitive on Person.name.
async function findMissingNames(
  tmdbId: number,
  mediaType: string,
  expected: string[],
): Promise<string[]> {
  if (expected.length === 0) return [];
  const credits = await prisma.personCredit.findMany({
    where:   { mediaId: tmdbId, mediaType },
    select:  { person: { select: { name: true } } },
  });
  const present = new Set<string>();
  for (const c of credits) {
    if (c.person?.name) present.add(c.person.name.trim().toLowerCase());
  }
  return expected.filter((n) => !present.has(n.trim().toLowerCase()));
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
    select: {
      id: true, tmdbId: true, mediaType: true, title: true,
      director: true, writer: true, actors: true,
    },
  });

  console.log(`Found ${items.length} MediaItem rows`);

  let processed = 0;
  let skipped = 0;            // all expected names already present
  let synced  = 0;            // had missing — sync ran
  let unresolved = 0;         // sync ran but some names still missing afterwards
  let failed = 0;
  const failures: Array<{ tmdbId: number; mediaType: string; title: string; error: string }> = [];
  const stillMissingAfterSync: Array<{ tmdbId: number; mediaType: string; title: string; missing: string[] }> = [];
  // Per-run audit of which allowlist entries actually applied — so the
  // report only shows ignores for titles that really exist and really
  // had those names in their string fields, not the entire constant.
  const ignoredApplied: Array<{ key: string; names: string[] }> = [];

  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    const tag = `[${i + 1}/${items.length}] tmdb-${m.tmdbId} ${m.mediaType} "${m.title}"`;

    if (m.mediaType !== 'movie' && m.mediaType !== 'tv') {
      console.log(`${tag} — unexpected mediaType, skipping`);
      skipped++;
      continue;
    }

    try {
      const allExpected = expectedNames(m);
      if (allExpected.length === 0) {
        // No actors/director/writer strings to validate against. Treat as
        // skip — there's nothing to enrich and no signal of missing data.
        skipped++;
        continue;
      }

      // Filter out known-unresolved names BEFORE the missing-detection
      // query — they'd never be matched anyway, and treating them as
      // "missing" would force a useless TMDb refetch on every rerun.
      const ignored = ignoredNamesFor(m.tmdbId, m.mediaType);
      const expected = allExpected.filter((n) => !ignored.has(n.trim().toLowerCase()));
      const ignoredHere = allExpected.filter((n) => ignored.has(n.trim().toLowerCase()));
      if (ignoredHere.length > 0) {
        ignoredApplied.push({
          key: `${m.mediaType}:${m.tmdbId}`,
          names: ignoredHere,
        });
      }
      if (expected.length === 0) {
        // Every expected name is on the ignore list for this title — no
        // genuine sync is needed.
        skipped++;
        continue;
      }

      const missing = await findMissingNames(m.tmdbId, m.mediaType, expected);
      if (missing.length === 0) {
        skipped++;
        if ((i + 1) % 25 === 0) {
          console.log(`${tag} — complete (running totals: skipped=${skipped} synced=${synced} failed=${failed})`);
        }
        continue;
      }

      console.log(`${tag} — missing [${missing.join(', ')}] → re-syncing`);
      const details = await fetchTmdbDetails(m.tmdbId, m.mediaType as MediaTypeKey);

      // Re-fetch the full row so the helper gets the same Prisma type it
      // sees from the live ingestion path (getOrCreateMediaItem).
      const fullMedia = await prisma.mediaItem.findUnique({ where: { id: m.id } });
      if (!fullMedia) {
        console.log(`${tag} — MediaItem disappeared mid-run, skipping`);
        skipped++;
        continue;
      }
      await syncPeopleCreditsForMediaItem(fullMedia, details);
      synced++;

      // A name still absent after the sync was filtered out by the helper
      // (cast slice, job whitelist): reported, not a failure. Uses the
      // ignore-filtered set, so known mismatches do not show up again.
      const stillMissing = await findMissingNames(m.tmdbId, m.mediaType, expected);
      if (stillMissing.length > 0) {
        console.log(`${tag} — still missing after sync: [${stillMissing.join(', ')}]`);
        stillMissingAfterSync.push({
          tmdbId: m.tmdbId, mediaType: m.mediaType, title: m.title, missing: stillMissing,
        });
        unresolved++;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`${tag} — FAILED: ${msg}`);
      failures.push({ tmdbId: m.tmdbId, mediaType: m.mediaType, title: m.title, error: msg });
      failed++;
    } finally {
      processed++;
    }
  }

  console.log('\n' + '='.repeat(70));
  console.log('MAIN-PEOPLE BACKFILL SUMMARY');
  console.log('='.repeat(70));
  console.log(`Total MediaItem:                ${items.length}`);
  console.log(`Processed:                      ${processed}`);
  console.log(`Skipped (all main present):     ${skipped}`);
  console.log(`Synced (had missing):           ${synced}`);
  console.log(`Synced but still missing names: ${unresolved}`);
  console.log(`Failed:                         ${failed}`);

  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const f of failures) {
      console.log(`  tmdb-${f.tmdbId} ${f.mediaType} "${f.title}" — ${f.error}`);
    }
  }
  if (stillMissingAfterSync.length > 0) {
    console.log('\nNames still missing after sync (NEW — not in allowlist):');
    for (const s of stillMissingAfterSync) {
      console.log(`  tmdb-${s.tmdbId} ${s.mediaType} "${s.title}" — [${s.missing.join(', ')}]`);
    }
  }

  if (ignoredApplied.length > 0) {
    console.log('\nIgnored known unresolved (from KNOWN_UNRESOLVED_PEOPLE):');
    for (const e of ignoredApplied) {
      for (const n of e.names) {
        console.log(`  ${e.key} ${n}`);
      }
    }
  }

  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
