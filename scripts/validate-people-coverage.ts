import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { splitPeopleNames } from '../lib/people-names';

const prisma = new PrismaClient();

type SourceKind = 'actor' | 'director' | 'writer';

// Same rules as scripts/prefill-people.ts
function splitNames(value: string | null): string[] {
  return splitPeopleNames(value).filter((s) => s.length >= 2);
}

// Strip role annotations like "(head writer)", "(uncredited)", "(voice)" before
// matching against Person rows. Must stay identical to cleanName() in
// prefill-people.ts, or the "missing" list drifts from what prefill inserted.
function cleanName(name: string): string {
  return name
    .replace(/\(.*?\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, ' ').trim();
}

// Loose key for formatting-mismatch detection: lowercase + drop non-alphanumerics.
// Maps "B. J. Novak" and "B.J. Novak" both to "bjnovak"; "Robert De Niro" and
// "Robert DeNiro" both to "robertdeniro".
function looseKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const MAX_LIST = 50;
const MAX_EXAMPLES_PER_NAME = 3;

async function main() {
  // 1 — load MediaItem (with title for example tracking)
  const items = await prisma.mediaItem.findMany({
    select: { title: true, actors: true, director: true, writer: true },
  });

  // 2 — extract unique names with their sources and example movie titles
  type Entry = {
    displayName: string;
    sources: Set<SourceKind>;
    examples: string[];
  };
  const extracted = new Map<string, Entry>();

  function record(name: string, source: SourceKind, movieTitle: string) {
    const key = normalizeKey(cleanName(name));
    if (!key) return;
    const existing = extracted.get(key);
    if (existing) {
      existing.sources.add(source);
      if (
        existing.examples.length < MAX_EXAMPLES_PER_NAME &&
        !existing.examples.includes(movieTitle)
      ) {
        existing.examples.push(movieTitle);
      }
      return;
    }
    extracted.set(key, {
      displayName: cleanName(name),
      sources: new Set([source]),
      examples: [movieTitle],
    });
  }

  for (const it of items) {
    for (const n of splitNames(it.actors)) record(n, 'actor', it.title);
    for (const n of splitNames(it.director)) record(n, 'director', it.title);
    for (const n of splitNames(it.writer)) record(n, 'writer', it.title);
  }

  // 3 — load Person table; build two lookup maps
  const persons = await prisma.person.findMany({
    select: { id: true, tmdbPersonId: true, name: true, knownForDept: true },
  });

  const personByNormName = new Map<
    string,
    (typeof persons)[number]
  >();
  const personByLooseKey = new Map<
    string,
    (typeof persons)[number]
  >();
  for (const p of persons) {
    personByNormName.set(normalizeKey(cleanName(p.name)), p);
    // First-write-wins for loose key — duplicates are unlikely; if any happen
    // we lose the "second" person but that's acceptable for hint-only matching.
    const lk = looseKey(cleanName(p.name));
    if (lk && !personByLooseKey.has(lk)) personByLooseKey.set(lk, p);
  }

  // 4 — classify each extracted name
  type ExactMatch = { entry: Entry; person: (typeof persons)[number] };
  type FormattingMismatch = {
    entry: Entry;
    person: (typeof persons)[number];
  };
  const exactMatches: ExactMatch[] = [];
  const formattingMismatches: FormattingMismatch[] = [];
  const missing: Entry[] = [];

  for (const [normKey, entry] of extracted.entries()) {
    const exact = personByNormName.get(normKey);
    if (exact) {
      exactMatches.push({ entry, person: exact });
      continue;
    }
    const looseHit = personByLooseKey.get(looseKey(cleanName(entry.displayName)));
    if (looseHit) {
      formattingMismatches.push({ entry, person: looseHit });
    } else {
      missing.push(entry);
    }
  }

  // 5 — report
  console.log('# People Coverage Validation\n');
  console.log(`MediaItem unique people:           ${extracted.size}`);
  console.log(`Person rows:                       ${persons.length}`);
  console.log(`Exact matches:                     ${exactMatches.length}`);
  console.log(`Missing names:                     ${missing.length}`);
  console.log(`Possible formatting mismatches:    ${formattingMismatches.length}`);

  if (missing.length > 0) {
    console.log('\n## Missing from Person');
    for (const entry of missing.slice(0, MAX_LIST)) {
      const sources = Array.from(entry.sources).sort().join('/');
      const examples = entry.examples.slice(0, MAX_EXAMPLES_PER_NAME).join(', ');
      console.log(
        `- ${entry.displayName} | sources: ${sources} | examples: ${examples}`
      );
    }
    if (missing.length > MAX_LIST) {
      console.log(`  …and ${missing.length - MAX_LIST} more`);
    }
  }

  if (formattingMismatches.length > 0) {
    console.log('\n## Possible formatting mismatches');
    for (const fm of formattingMismatches.slice(0, MAX_LIST)) {
      const reason = describeMismatch(fm.entry.displayName, fm.person.name);
      console.log(
        `- ${fm.entry.displayName} -> ${fm.person.name} | reason: ${reason}`
      );
    }
    if (formattingMismatches.length > MAX_LIST) {
      console.log(`  …and ${formattingMismatches.length - MAX_LIST} more`);
    }
  }

  // 7 — exit code
  if (missing.length > 0) {
    process.exitCode = 1;
  }
}

function describeMismatch(a: string, b: string): string {
  const stripPunct = (s: string) => s.replace(/[^A-Za-z0-9\s]/g, '');
  const stripSpaces = (s: string) => s.replace(/\s+/g, '');
  const aNoPunct = stripPunct(a).toLowerCase();
  const bNoPunct = stripPunct(b).toLowerCase();
  const aNoSpace = stripSpaces(aNoPunct);
  const bNoSpace = stripSpaces(bNoPunct);
  if (aNoPunct.replace(/\s+/g, ' ').trim() !== bNoPunct.replace(/\s+/g, ' ').trim()) {
    return aNoSpace === bNoSpace ? 'spacing difference' : 'punctuation difference';
  }
  return 'punctuation difference';
}

main()
  .catch((e: unknown) => {
    console.error('FAIL', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
