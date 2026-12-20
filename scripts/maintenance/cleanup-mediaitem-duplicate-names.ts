// One-shot cleanup of MediaItem.director / writer / actors on rows ingested
// before lib/media-item-service.ts deduplicated names: TMDb lists a person once
// per role (James Cameron as Director and Writer on Aliens), so the joined
// strings repeated names. Idempotent: a row is updated only when its cleaned
// value differs. No TMDb calls; a string rewrite of existing rows only.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../../lib/create-prisma-client';
import { PEOPLE_NAME_SEPARATOR, joinPeopleNames } from '../../lib/people-names';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

function uniqueNamesInOrder(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const n of names) {
    const trimmed = n.trim();
    const key = trimmed.toLowerCase();

    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }

  return out;
}

// Returns the cleaned string, or null when nothing is left. An unchanged value
// comes back as the original string, so the caller sees no diff.
function cleanField(value: string | null): string | null {
  if (value == null) return null;
  const parts = value.split(PEOPLE_NAME_SEPARATOR);
  const cleaned = uniqueNamesInOrder(parts);
  const rejoined = joinPeopleNames(cleaned);
  return rejoined === value ? value : (rejoined.length === 0 ? null : rejoined);
}

type FieldName = 'director' | 'writer' | 'actors';
const FIELDS: FieldName[] = ['director', 'writer', 'actors'];

async function main() {
  const rows = await prisma.mediaItem.findMany({
    where: {
      OR: [
        { director: { not: null } },
        { writer:   { not: null } },
        { actors:   { not: null } },
      ],
    },
    select: {
      id: true,
      title: true,
      director: true,
      writer: true,
      actors: true,
    },
  });

  let scanned = 0;
  let updated = 0;
  let unchanged = 0;

  for (const row of rows) {
    scanned += 1;

    const patch: Partial<Record<FieldName, string | null>> = {};
    const changedFields: FieldName[] = [];

    for (const field of FIELDS) {
      const before = row[field];
      const after = cleanField(before);
      if (after !== before) {
        patch[field] = after;
        changedFields.push(field);
      }
    }

    if (changedFields.length === 0) {
      unchanged += 1;
      continue;
    }

    try {
      await prisma.mediaItem.update({
        where: { id: row.id },
        data: patch,
      });
      updated += 1;
      console.log(
        `[cleanup] updated id=${row.id} title=${JSON.stringify(row.title)} fields=${changedFields.join(',')}`,
      );
      for (const f of changedFields) {
        console.log(`           ${f}: ${JSON.stringify(row[f])} -> ${JSON.stringify(patch[f])}`);
      }
    } catch (err) {
      console.error(`[cleanup] update failed for id=${row.id}:`, err);
    }
  }

  console.log('---');
  console.log(`scanned:   ${scanned}`);
  console.log(`updated:   ${updated}`);
  console.log(`unchanged: ${unchanged}`);
}

main()
  .catch((err: unknown) => {
    console.error('[cleanup] fatal:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
