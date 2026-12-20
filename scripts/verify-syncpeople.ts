// Smoke test for syncPeopleCreditsForMediaItem.
// Uses fake tmdb ids in the 999_999_* range so it can't collide with real
// TMDB rows. No network calls — feeds the helper a synthetic credits payload
// shaped like TMDB's response. Cleans up everything it inserts.
import 'dotenv/config';
import { createPrismaClient } from '../lib/create-prisma-client';
import {
  syncPeopleCreditsForMediaItem,
} from '../lib/media-item-service';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

const TEST_TMDB_ID = 999_999_801;
const TEST_PERSON_BASE = 999_999_700; // person ids: 700, 701, 702, 703, 704, 705, 706
const TEST_CREDIT_PREFIX = '__synctest__';

const fakeMovieDetails = {
  id: TEST_TMDB_ID,
  title: '__SyncTest Movie__',
  credits: {
    crew: [
      { id: TEST_PERSON_BASE + 0, credit_id: `${TEST_CREDIT_PREFIX}d0`, name: 'Test Director', profile_path: '/d.jpg', job: 'Director', department: 'Directing' },
      { id: TEST_PERSON_BASE + 1, credit_id: `${TEST_CREDIT_PREFIX}w0`, name: 'Test Writer',   profile_path: null,     job: 'Writer',   department: 'Writing' },
      { id: TEST_PERSON_BASE + 0, credit_id: `${TEST_CREDIT_PREFIX}p0`, name: 'Test Director', profile_path: '/d.jpg', job: 'Producer', department: 'Production' }, // same person, different role — should NOT be picked (filter only Director/Writer/Screenplay/Story)
    ],
    cast: [
      { id: TEST_PERSON_BASE + 2, credit_id: `${TEST_CREDIT_PREFIX}c0`, name: 'Star One',   profile_path: '/s1.jpg', character: 'Hero' },
      { id: TEST_PERSON_BASE + 3, credit_id: `${TEST_CREDIT_PREFIX}c1`, name: 'Star Two',   profile_path: null,      character: 'Villain' },
      { id: TEST_PERSON_BASE + 4, credit_id: `${TEST_CREDIT_PREFIX}c2`, name: 'Star Three', profile_path: null,      character: 'Mentor' },
      { id: TEST_PERSON_BASE + 5, credit_id: `${TEST_CREDIT_PREFIX}c3`, name: 'Star Four',  profile_path: null,      character: 'Sidekick' },
      { id: TEST_PERSON_BASE + 6, credit_id: `${TEST_CREDIT_PREFIX}c4`, name: 'Star Five',  profile_path: null,      character: 'Mom' },
      { id: TEST_PERSON_BASE + 6, credit_id: `${TEST_CREDIT_PREFIX}c5`, name: 'Star Six',   profile_path: null,      character: 'NotPicked' }, // 6th cast — must be ignored (top-5 cap)
    ],
  },
};

async function cleanup(): Promise<void> {
  await prisma.personCredit.deleteMany({
    where: { tmdbCreditId: { startsWith: TEST_CREDIT_PREFIX } },
  });
  await prisma.person.deleteMany({
    where: { tmdbPersonId: { gte: TEST_PERSON_BASE, lte: TEST_PERSON_BASE + 99 } },
  });
  await prisma.mediaItem.deleteMany({
    where: { tmdbId: { in: [TEST_TMDB_ID, TEST_TMDB_ID + 1] } },
  });
}

async function main() {
  let ok = 0, fail = 0;
  const pass = (m: string) => { console.log(`  PASS — ${m}`); ok++; };
  const bad  = (m: string) => { console.log(`  FAIL — ${m}`); fail++; };

  await cleanup();

  console.log('=== 1. Seed a MediaItem (no UserMedia) ===');
  const mediaItem = await prisma.mediaItem.create({
    data: {
      tmdbId: TEST_TMDB_ID,
      mediaType: 'movie',
      title: '__SyncTest Movie__',
      releaseDate: '2024-06-15',
      posterPath: '/synctest.jpg',
    },
  });
  console.log(`   created MediaItem.id=${mediaItem.id}`);

  const umBefore = await prisma.userMedia.count();

  console.log('\n=== 2. First sync — should create Person + PersonCredit rows ===');
  await syncPeopleCreditsForMediaItem(mediaItem, fakeMovieDetails);

  const persons = await prisma.person.findMany({
    where: { tmdbPersonId: { gte: TEST_PERSON_BASE, lte: TEST_PERSON_BASE + 99 } },
    orderBy: { tmdbPersonId: 'asc' },
  });
  // Expected unique persons: 0 (Director, also producer-but-skipped), 1 (Writer), 2..6 (cast top-5)
  // = 7 rows total
  persons.length === 7
    ? pass(`7 Person rows (got ${persons.length})`)
    : bad(`expected 7 Person rows, got ${persons.length}`);

  const credits = await prisma.personCredit.findMany({
    where: { tmdbCreditId: { startsWith: TEST_CREDIT_PREFIX } },
    orderBy: { tmdbCreditId: 'asc' },
  });
  // Expected credits: d0 (Director), w0 (Writer), c0..c4 (top-5 cast). Total = 7.
  // p0 (Producer) is filtered out by job whitelist.
  // c5 (6th cast) is filtered out by top-5 slice.
  credits.length === 7
    ? pass(`7 PersonCredit rows (got ${credits.length})`)
    : bad(`expected 7 PersonCredit rows, got ${credits.length}`);

  const directorCredit = credits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}d0`);
  directorCredit?.job === 'Director' && directorCredit?.department === 'Directing'
    ? pass('director credit has job=Director, department=Directing')
    : bad(`director credit shape: job=${directorCredit?.job} dept=${directorCredit?.department}`);

  const writerCredit = credits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}w0`);
  writerCredit?.job === 'Writer' && writerCredit?.department === 'Writing'
    ? pass('writer credit has job=Writer, department=Writing')
    : bad(`writer credit shape: job=${writerCredit?.job} dept=${writerCredit?.department}`);

  const castCredit = credits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}c0`);
  castCredit?.character === 'Hero' && castCredit?.department === 'Acting' && castCredit?.job == null
    ? pass('cast credit has character set, department=Acting, job=null')
    : bad(`cast credit shape: char=${castCredit?.character} dept=${castCredit?.department} job=${castCredit?.job}`);

  const producerCredit = credits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}p0`);
  producerCredit == null
    ? pass('producer credit (job=Producer) correctly filtered out')
    : bad(`producer credit was created — should be skipped`);

  const sixthCast = credits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}c5`);
  sixthCast == null
    ? pass('6th cast member correctly skipped (top-5 cap)')
    : bad('6th cast member was created — top-5 cap not enforced');

  // mediaId / mediaType / title / releaseDate / posterPath copied from MediaItem
  const refCredit = credits[0];
  refCredit?.mediaId === TEST_TMDB_ID && refCredit?.mediaType === 'movie' && refCredit?.title === '__SyncTest Movie__'
    ? pass('credit mirrors MediaItem.tmdbId/mediaType/title')
    : bad(`credit mirror mismatch: ${refCredit?.mediaId}/${refCredit?.mediaType}/${refCredit?.title}`);
  refCredit?.releaseDate?.toISOString().startsWith('2024-06-15')
    ? pass('credit.releaseDate parsed from MediaItem.releaseDate')
    : bad(`credit.releaseDate=${refCredit?.releaseDate?.toISOString()}`);

  console.log('\n=== 3. UserMedia unchanged ===');
  const umAfter = await prisma.userMedia.count();
  umAfter === umBefore
    ? pass(`UserMedia count unchanged (${umAfter})`)
    : bad(`UserMedia drift ${umBefore} -> ${umAfter}`);

  console.log('\n=== 4. Second sync — must be idempotent (no new rows) ===');
  await syncPeopleCreditsForMediaItem(mediaItem, fakeMovieDetails);
  const personsAfter = await prisma.person.count({
    where: { tmdbPersonId: { gte: TEST_PERSON_BASE, lte: TEST_PERSON_BASE + 99 } },
  });
  const creditsAfter = await prisma.personCredit.count({
    where: { tmdbCreditId: { startsWith: TEST_CREDIT_PREFIX } },
  });
  personsAfter === 7 && creditsAfter === 7
    ? pass(`row counts unchanged on second sync (Person=${personsAfter}, Credit=${creditsAfter})`)
    : bad(`drift on idempotent sync: Person=${personsAfter}, Credit=${creditsAfter}`);

  console.log('\n=== 5. TV path — created_by + aggregate_credits ===');
  const tvMedia = await prisma.mediaItem.create({
    data: {
      tmdbId: TEST_TMDB_ID + 1,
      mediaType: 'tv',
      title: '__SyncTest Series__',
      releaseDate: '2023-01-01',
      posterPath: '/tv.jpg',
    },
  });
  const fakeTVDetails = {
    id: TEST_TMDB_ID + 1,
    name: '__SyncTest Series__',
    created_by: [
      { id: TEST_PERSON_BASE + 10, credit_id: `${TEST_CREDIT_PREFIX}cr0`, name: 'TV Creator', profile_path: '/cr.jpg' },
    ],
    aggregate_credits: {
      cast: [
        {
          id: TEST_PERSON_BASE + 11,
          name: 'TV Lead',
          profile_path: '/lead.jpg',
          roles: [
            { credit_id: `${TEST_CREDIT_PREFIX}tv0`, character: 'Leader', episode_count: 30 },
            { credit_id: `${TEST_CREDIT_PREFIX}tv0b`, character: 'Flashback Leader', episode_count: 5 },
          ],
        },
        {
          id: TEST_PERSON_BASE + 12,
          name: 'TV Sidekick',
          profile_path: null,
          roles: [{ credit_id: `${TEST_CREDIT_PREFIX}tv1`, character: 'Helper', episode_count: 25 }],
        },
      ],
    },
  };
  await syncPeopleCreditsForMediaItem(tvMedia, fakeTVDetails);

  const tvPersons = await prisma.person.findMany({
    where: { tmdbPersonId: { gte: TEST_PERSON_BASE + 10, lte: TEST_PERSON_BASE + 99 } },
  });
  tvPersons.length === 3
    ? pass(`3 TV Person rows (creator + 2 cast)`)
    : bad(`expected 3 TV Person rows, got ${tvPersons.length}`);

  const tvCredits = await prisma.personCredit.findMany({
    where: { tmdbCreditId: { startsWith: TEST_CREDIT_PREFIX }, mediaId: TEST_TMDB_ID + 1 },
  });
  tvCredits.length === 3
    ? pass(`3 TV PersonCredit rows`)
    : bad(`expected 3 TV PersonCredit rows, got ${tvCredits.length}`);

  const creator = tvCredits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}cr0`);
  creator?.job === 'Creator' && creator?.department === 'Creation'
    ? pass('creator credit has job=Creator, department=Creation')
    : bad(`creator shape: job=${creator?.job} dept=${creator?.department}`);

  const tvLead = tvCredits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}tv0`);
  tvLead?.character === 'Leader'
    ? pass('TV cast picked first role (multi-role person)')
    : bad(`TV lead character=${tvLead?.character}`);

  const tv0bSkipped = tvCredits.find((c) => c.tmdbCreditId === `${TEST_CREDIT_PREFIX}tv0b`);
  tv0bSkipped == null
    ? pass('Second role of same TV person correctly skipped (one credit per cast member)')
    : bad('second role was created — multi-role expansion not gated');

  console.log('\n=== 6. Cleanup ===');
  await cleanup();
  const leftPerson = await prisma.person.count({ where: { tmdbPersonId: { gte: TEST_PERSON_BASE, lte: TEST_PERSON_BASE + 99 } } });
  const leftCredit = await prisma.personCredit.count({ where: { tmdbCreditId: { startsWith: TEST_CREDIT_PREFIX } } });
  const leftMedia = await prisma.mediaItem.count({ where: { tmdbId: { in: [TEST_TMDB_ID, TEST_TMDB_ID + 1] } } });
  leftPerson === 0 && leftCredit === 0 && leftMedia === 0
    ? pass('cleanup removed all test rows')
    : bad(`cleanup leaks: persons=${leftPerson} credits=${leftCredit} media=${leftMedia}`);

  console.log(`\n=== RESULT: ${fail === 0 ? 'PASS' : 'FAIL'} (${ok} ok, ${fail} fail) ===`);
  await prisma.$disconnect();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  try { await cleanup(); } catch (cleanupError) { console.error('Cleanup failed, test rows may remain:', cleanupError); }
  await prisma.$disconnect();
  process.exit(2);
});
