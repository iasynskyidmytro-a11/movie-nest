// The list of /nest and /wishlist, read from the database. Both pages take it from
// here.
//
// The browser gets the whole list: the filters, the search and "Select all" work on
// all of it. So one large library is a lot of memory for the server, most of it
// outside the JavaScript heap, in the engine of Prisma. Two things keep it small:
// the rows are read in parts, and one list is read at a time. What it costs
// otherwise: docs/ARCHITECTURE_DECISIONS.md, "The list of a library is read in
// parts, one list at a time".

import pLimit, { type LimitFunction } from 'p-limit';
import { VISIBLE_TITLE } from '@/lib/adult-content';
import { attachFranchiseReleasedCounts, formatUserMediaSlim, userMediaSlimSelect } from '@/lib/format-user-media';
import { prisma } from '@/lib/prisma';

const PART_SIZE = 1000;

/** For one list, from its turn to its end. */
const TIME_LIMIT_MS = 30_000;

/** The queue of everybody, and one of each person whose reads are under way. */
type Queues = { common: LimitFunction; own: Map<string, LimitFunction> };

// On `globalThis`: each bundle has a module of its own, and both pages wait in the
// same queues.
const QUEUES = Symbol.for('movienest.libraryList.queues');

function queues(): Queues {
  const holder = globalThis as unknown as Record<symbol, Queues | undefined>;
  return (holder[QUEUES] ??= { common: pLimit(1), own: new Map() });
}

/** One read at a time, and of each person one at most in the common queue: many of one do not hold up the others. */
function inTurn<T>(userId: string, read: () => Promise<T>): Promise<T> {
  const { common, own } = queues();
  const mine = own.get(userId) ?? pLimit(1);
  own.set(userId, mine);
  return mine(async () => {
    try {
      return await common(read);
    } finally {
      // Nobody waits in it any more. The next read of this person makes a new one.
      if (mine.pendingCount === 0) own.delete(userId);
    }
  });
}

/** Every title of the Nest or of the Planned list that may be shown, the last one added first. */
export function readLibraryList(userId: string, { inWishList }: { inWishList: boolean }) {
  return inTurn(userId, () => withTimeLimit(readList(userId, inWishList)));
}

async function readList(userId: string, inWishList: boolean) {
  const list = await readInParts(userId, inWishList);
  // Sets `releasedPartsCount`, so the franchise filter of the list applies the same
  // `>= 2 released parts` rule as /franchises.
  return attachFranchiseReleasedCounts(list);
}

// The limits of PostgreSQL and of Prisma need a connection that answers. On one that
// has gone silent a read does not end, and everybody would wait behind it. One that
// ends late after all does no harm: it writes nothing.
async function withTimeLimit<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeLimit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`the list of a library was not read in ${TIME_LIMIT_MS} ms`)), TIME_LIMIT_MS);
  });
  try {
    return await Promise.race([read, timeLimit]);
  } finally {
    clearTimeout(timer);
  }
}

function readInParts(userId: string, inWishList: boolean) {
  // One snapshot for all the parts: a bulk move that is saved between two of them
  // would otherwise leave half of its titles in the list.
  return prisma.$transaction(async (tx) => {
    const list: Array<ReturnType<typeof formatUserMediaSlim>> = [];
    for (let last: { createdAt: Date; id: string } | undefined; ;) {
      const rows = await tx.userMedia.findMany({
        where: {
          userId,
          inWishList,
          mediaItem: VISIBLE_TITLE,
          ...(last && { OR: [{ createdAt: { lt: last.createdAt } }, { createdAt: last.createdAt, id: { lt: last.id } }] }),
        },
        select:  { id: true, ...userMediaSlimSelect },
        // `id` is unique: rows that were added together have one `createdAt`, and the
        // next part has to go on after exactly one of them.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take:    PART_SIZE,
      });
      for (const row of rows) list.push(formatUserMediaSlim(row));
      if (rows.length < PART_SIZE) return list;
      last = rows[rows.length - 1];
    }
  }, {
    isolationLevel: 'RepeatableRead',
    // As long as any other query waits for a free connection.
    maxWait: 10_000,
    timeout: 20_000,
  });
}
