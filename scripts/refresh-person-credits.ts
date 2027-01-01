import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { refreshPersonCache } from '../lib/person-cache';
import { runTmdbInBackground } from '../lib/tmdb';

const prisma = createPrismaClient();

async function main() {
  const persons = await prisma.person.findMany({
    select: { tmdbPersonId: true },
    orderBy: { id: 'asc' },
  });
  const total = persons.length;
  console.log(`Refreshing credits for ${total} persons sequentially…\n`);

  let successful = 0;
  let errors = 0;

  for (let i = 0; i < total; i++) {
    const id = persons[i].tmdbPersonId;
    const startedAt = new Date();
    try {
      await refreshPersonCache(id);
      // refreshPersonCache does not throw when it fails, and the false it
      // returns then is not relied on here: the iteration is successful only if
      // creditsSyncedAt advanced past the timestamp captured before the call.
      const post = await prisma.person.findUnique({
        where: { tmdbPersonId: id },
        select: { creditsSyncedAt: true },
      });
      if (post?.creditsSyncedAt && post.creditsSyncedAt >= startedAt) {
        successful++;
      } else {
        errors++;
        console.error('Failed:', id);
      }
    } catch (err) {
      errors++;
      console.error('Failed:', id, err);
    }

    if ((i + 1) % 25 === 0) {
      console.log(`Refreshing credits ${i + 1} / ${total}`);
    }
  }

  console.log('\n— Summary —');
  console.log(`Persons processed:   ${total}`);
  console.log(`Successful refresh:  ${successful}`);
  console.log(`Errors:              ${errors}`);
}

runTmdbInBackground(main)
  .catch((e: unknown) => {
    console.error('FATAL', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
