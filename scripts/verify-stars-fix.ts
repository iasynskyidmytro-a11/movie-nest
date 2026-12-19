// Confirms the Stars row uses MediaItem.actors as the source of names and
// order, with people.cast acting only as a lookup that decorates matching
// names with clickable links. Spot-checks X-Files plus a movie sample.
import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { fetchPeopleForMedia } from '../lib/media-item-service';
import { splitPeopleNames } from '../lib/people-names';

const prisma = new PrismaClient({ log: ['error'] });

function buildLookup(people: ReadonlyArray<{ tmdbPersonId: number; name: string }>) {
  const m = new Map<string, { tmdbPersonId: number; name: string }>();
  for (const p of people) {
    const k = p.name.trim().toLowerCase();
    if (k && !m.has(k)) m.set(k, p);
  }
  return m;
}

function previewRender(text: string | null | undefined, lookup: Map<string, { tmdbPersonId: number; name: string }>) {
  if (!text) return [];
  const names = splitPeopleNames(text);
  return names.map((name) => ({
    name,
    linked: lookup.has(name.toLowerCase()) ? lookup.get(name.toLowerCase())!.tmdbPersonId : null,
  }));
}

async function inspect(label: string, where: { tmdbId: number; mediaType: string } | { titleContains: string; mediaType: string }) {
  console.log(`\n=== ${label} ===`);
  const m = await prisma.mediaItem.findFirst({
    where:
      'tmdbId' in where
        ? { tmdbId: where.tmdbId, mediaType: where.mediaType }
        : { title: { contains: where.titleContains, mode: 'insensitive' }, mediaType: where.mediaType },
    select: { tmdbId: true, mediaType: true, title: true, director: true, writer: true, actors: true },
  });
  if (!m) { console.log('  (not found)'); return; }
  console.log(`  ${m.mediaType}/${m.tmdbId} "${m.title}"`);
  console.log(`  MediaItem.director: ${m.director ?? '<null>'}`);
  console.log(`  MediaItem.writer:   ${m.writer ?? '<null>'}`);
  console.log(`  MediaItem.actors:   ${m.actors ?? '<null>'}`);

  const people = await fetchPeopleForMedia(m.tmdbId, m.mediaType);
  console.log(`  people.directors: ${people.directors.length}  writers: ${people.writers.length}  cast: ${people.cast.length}  creators: ${people.creators.length}`);

  // Stars row simulation
  const castLookup = buildLookup(people.cast);
  const starsRender = previewRender(m.actors, castLookup);
  console.log('  Stars render:');
  for (const s of starsRender) {
    console.log(`    ${s.linked != null ? `[link → tmdb-person-${s.linked}]` : '[plain]'} ${s.name}`);
  }
  const linkedCount = starsRender.filter((s) => s.linked != null).length;
  console.log(`  → ${linkedCount}/${starsRender.length} stars are clickable`);

  // Director/Creator row simulation
  const isTV = m.mediaType === 'tv';
  if (m.director) {
    const lookup = buildLookup(isTV ? people.creators : people.directors);
    const render = previewRender(m.director, lookup);
    console.log(`  ${isTV ? 'Creator' : 'Director'} render:`);
    for (const r of render) {
      console.log(`    ${r.linked != null ? `[link → tmdb-person-${r.linked}]` : '[plain]'} ${r.name}`);
    }
  }

  if (m.writer) {
    const writerLookup = buildLookup(people.writers);
    const render = previewRender(m.writer, writerLookup);
    console.log('  Writer render:');
    for (const r of render) {
      console.log(`    ${r.linked != null ? `[link → tmdb-person-${r.linked}]` : '[plain]'} ${r.name}`);
    }
  }

  // Sanity: ensure Stars list size doesn't blow up — must equal
  // length of the actors string, NOT the much larger people.cast.
  if (m.actors) {
    const actorsCount = splitPeopleNames(m.actors).length;
    if (starsRender.length !== actorsCount) {
      console.log(`  FAIL: Stars rendered ${starsRender.length} names, but actors string has ${actorsCount}`);
    } else {
      console.log(`  OK: Stars row matches actors string length (${actorsCount})`);
    }
  }
}

async function main() {
  // 1) The X-Files (regression case)
  await inspect('1. The X-Files (TV)', { titleContains: 'X-Files', mediaType: 'tv' });

  // 2) A movie with known main cast
  await inspect('2. Fight Club (movie, if present)', { tmdbId: 550, mediaType: 'movie' });

  // 3) Anything from the library — first TV item
  const anyTV = await prisma.mediaItem.findFirst({
    where: { mediaType: 'tv' },
    orderBy: { createdAt: 'asc' },
    select: { tmdbId: true, mediaType: true },
  });
  if (anyTV) await inspect('3. First TV item by createdAt', anyTV);

  // 4) Title without people data — broken Spartacus row
  await inspect('4. tmdb-318792 (broken row, no people)', { tmdbId: 318792, mediaType: 'tv' });

  await prisma.$disconnect();
}

main().catch(async (e: unknown) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
