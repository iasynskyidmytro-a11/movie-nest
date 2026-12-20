// One-shot fix: sets `PersonCredit.department = 'Acting'` on cast rows (non-null
// `character`) that older versions of the lazy `/people` import
// (lib/person-cache.ts → buildCastRow) left NULL. The upsert uses `update: {}`,
// so a later write by the catalog path cannot correct them. The UI is unaffected
// (projectPeopleFromCredits also checks `character`), but raw queries on
// department = 'Acting' would miss part of the cast.
//
// Usage:
//   npx tsx scripts/maintenance/backfill-cast-department.ts [--dry-run]
//
// Idempotent: one scoped UPDATE, no TMDB calls; a rerun matches zero rows.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../../lib/create-prisma-client';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

async function main() {
  const dryRun = process.argv.includes('--dry-run');

  const candidates = await prisma.personCredit.count({
    where: { department: null, character: { not: null } },
  });

  console.log(
    `[backfill-cast-department] ${candidates} cast rows have department=NULL (would-set 'Acting').`,
  );

  if (candidates === 0) {
    console.log('  nothing to do.');
    return;
  }
  if (dryRun) {
    console.log('  dry-run — no writes.');
    return;
  }

  const result = await prisma.personCredit.updateMany({
    where: { department: null, character: { not: null } },
    data:  { department: 'Acting' },
  });

  console.log(`  updated ${result.count} rows.`);
}

main()
  .catch((err: unknown) => {
    console.error('[backfill-cast-department] fatal:', err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
