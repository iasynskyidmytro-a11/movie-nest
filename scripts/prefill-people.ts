import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { adultMark } from '../lib/adult-content';
import { searchPerson, runTmdbInBackground } from '../lib/tmdb';
import { splitPeopleNames } from '../lib/people-names';
import type { TmdbPersonListItem } from '../types/tmdb';

const prisma = createPrismaClient();

type SourceKind = 'actor' | 'director' | 'writer';

const DEPT_FOR_SOURCE: Record<SourceKind, string> = {
  actor: 'Acting',
  director: 'Directing',
  writer: 'Writing',
};

// Pace of the name searches: parallel within batch, sequential between
// batches. lib/tmdb.ts caps the parallel requests on its own.
const BATCH_SIZE = 25;
const DELAY_BETWEEN_BATCHES_MS = 7000;

function splitNames(value: string | null): string[] {
  return splitPeopleNames(value).filter((s) => s.length >= 2);
}

// Strip role annotations like "(head writer)", "(uncredited)", "(voice)" so
// the cleaned form is searchable in TMDB. Preserves casing and non-paren
// punctuation, so suffixes like "Jr.", "Sr.", "III" are kept intact.
function cleanName(name: string): string {
  return name
    .replace(/\(.*?\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, ' ').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

type Outcome =
  | { kind: 'inserted' }
  | { kind: 'existing' }
  | { kind: 'no-match' }
  | { kind: 'error'; message: string };

async function resolveAndUpsert(
  displayName: string,
  sources: Set<SourceKind>
): Promise<Outcome> {
  let data;
  try {
    data = await searchPerson(displayName);
  } catch (err) {
    return {
      kind: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
  }

  const candidates = (data?.results ?? []).filter(
    (p): p is TmdbPersonListItem & { id: number; name: string } =>
      p && typeof p.id === 'number' && typeof p.name === 'string'
  );
  if (candidates.length === 0) return { kind: 'no-match' };

  const preferredDepts = new Set(
    Array.from(sources).map((s) => DEPT_FOR_SOURCE[s])
  );
  const preferred = candidates.find(
    (p) =>
      typeof p.known_for_department === 'string' &&
      preferredDepts.has(p.known_for_department)
  );
  const best = preferred ?? candidates[0];

  // Idempotent: skip without overwriting if Person already exists.
  const existing = await prisma.person.findUnique({
    where: { tmdbPersonId: best.id },
    select: { id: true },
  });
  if (existing) return { kind: 'existing' };

  // The empty `update` absorbs a race in a batch where two name strings
  // resolve to the same tmdbPersonId. Null sync timestamps let the lazy
  // refresh fill details and credits on first view.
  await prisma.person.upsert({
    where: { tmdbPersonId: best.id },
    update: {},
    create: {
      tmdbPersonId: best.id,
      ...adultMark(best),
      name: best.name,
      profilePath: best.profile_path ?? null,
      knownForDept: best.known_for_department ?? null,
      popularity: typeof best.popularity === 'number' ? best.popularity : null,
      detailsSyncedAt: null,
      creditsSyncedAt: null,
    },
  });
  return { kind: 'inserted' };
}

async function main() {
  console.log('— Phase 6 — Person catalog prefill from MediaItem —\n');

  const rows = await prisma.mediaItem.findMany({
    select: { actors: true, director: true, writer: true },
  });
  console.log(`MediaItem rows scanned: ${rows.length}`);

  const collected = new Map<
    string,
    { displayName: string; sources: Set<SourceKind> }
  >();

  function add(name: string, source: SourceKind) {
    const key = normalizeKey(name);
    if (!key) return;
    const entry = collected.get(key) ?? {
      displayName: name,
      sources: new Set<SourceKind>(),
    };
    entry.sources.add(source);
    collected.set(key, entry);
  }

  for (const row of rows) {
    for (const n of splitNames(row.actors)) add(cleanName(n), 'actor');
    for (const n of splitNames(row.director)) add(cleanName(n), 'director');
    for (const n of splitNames(row.writer)) add(cleanName(n), 'writer');
  }

  const work = Array.from(collected.values());
  const total = work.length;
  console.log(`Unique people discovered: ${total}\n`);

  let inserted = 0;
  let skippedExisting = 0;
  let skippedNoMatch = 0;
  let errors = 0;
  let processed = 0;

  for (let i = 0; i < work.length; i += BATCH_SIZE) {
    const batch = work.slice(i, i + BATCH_SIZE);
    const outcomes = await Promise.all(
      batch.map((entry) => resolveAndUpsert(entry.displayName, entry.sources))
    );
    for (const o of outcomes) {
      switch (o.kind) {
        case 'inserted':
          inserted++;
          break;
        case 'existing':
          skippedExisting++;
          break;
        case 'no-match':
          skippedNoMatch++;
          break;
        case 'error':
          errors++;
          break;
      }
    }
    processed += batch.length;
    console.log(
      `  Processed ${processed} / ${total} | inserted ${inserted} | existing ${skippedExisting} | no-match ${skippedNoMatch} | errors ${errors}`
    );

    if (i + BATCH_SIZE < work.length) {
      await sleep(DELAY_BETWEEN_BATCHES_MS);
    }
  }

  console.log('\n— Summary —');
  console.log(`MediaItem rows scanned:      ${rows.length}`);
  console.log(`Unique people discovered:    ${total}`);
  console.log(`Inserted new Person rows:    ${inserted}`);
  console.log(`Skipped (already in DB):     ${skippedExisting}`);
  console.log(`Skipped (no TMDB match):     ${skippedNoMatch}`);
  console.log(`Errors:                      ${errors}`);
}

runTmdbInBackground(main)
  .catch((e: unknown) => {
    console.error('FATAL', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
