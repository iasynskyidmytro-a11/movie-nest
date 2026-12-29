// What is checked in an answer of TMDb before a row is written from it: a wrong
// answer would replace good data, or make a row under a number nobody asked for.
//
// Not a validation of every field or of every answer: `types/tmdb.ts` says what
// is checked and what is relied on.

/**
 * The answer does not tell what was asked for. A class of its own, because the
 * reader then serves what is stored, if it was read before.
 */
export class UnreadableTmdbAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableTmdbAnswerError';
  }
}

/** Whether TMDb answered and the answer cannot be used. A body that is not JSON comes as a `SyntaxError`. */
export function isUnreadableAnswer(err: unknown): err is Error {
  return err instanceof UnreadableTmdbAnswerError || err instanceof SyntaxError;
}

// ─── What the answer is about ─────────────────────────────────────────────────
// The details of a title, a franchise or a person. Both checks throw: nothing is
// written then and no date moves.

/** Throws unless the answer is about the id it was asked for. */
export function assertAnswerIsFor(
  what: string,
  id: number,
  answer: { id?: unknown } | null | undefined,
): void {
  const got = answer?.id;
  if (got !== id) {
    throw new UnreadableTmdbAnswerError(`TMDb answer for ${what} ${id} is about ${typeof got === 'number' ? got : 'no id'}`);
  }
}

/** Throws unless the answer names what it is about. */
export function assertHasName(what: string, id: number, name: unknown): asserts name is string {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new UnreadableTmdbAnswerError(`TMDb answer for ${what} ${id} has no name`);
  }
}

// ─── Images, the parts of a franchise, votes ──────────────────────────────────
// Here an answer that says "none" - an empty list, `null` for an image, 0 votes -
// is told apart from one that does not tell: a field that is missing or malformed.

/**
 * The entries of a list, an empty one included. Throws `UnreadableTmdbAnswerError`
 * when there is no list, and also when a single entry cannot be read: without
 * that entry the rest would pass for the whole list.
 */
export function readList<T, R extends T>(
  what: string,
  list: T[] | null | undefined,
  isReadable: (entry: T | null | undefined) => entry is R,
): R[] {
  if (!Array.isArray(list) || !list.every(isReadable)) {
    throw new UnreadableTmdbAnswerError(`TMDb answer cannot be read: ${what}`);
  }
  return list;
}

/** The path of an image file: "/abc.jpg". */
export function isImagePath(value: unknown): value is string {
  return typeof value === 'string' && /^\/./.test(value);
}

/** The same for a field that holds one image: `null` is TMDb's word that there is none. */
export function isImagePathOrNone(value: unknown): value is string | null {
  return value === null || isImagePath(value);
}

/**
 * Whether the answer tells the rating, 0 to 10, and the number of votes behind
 * it. The two are read together or not at all. 0 and 0: nobody has voted yet.
 */
export function hasVotes<T extends { vote_average?: unknown; vote_count?: unknown }>(
  answer: T,
): answer is T & { vote_average: number; vote_count: number } {
  const { vote_average: rating, vote_count: votes } = answer;
  // NaN fails every comparison, Infinity the upper bound.
  return typeof rating === 'number' && rating >= 0 && rating <= 10
    && typeof votes === 'number' && Number.isInteger(votes) && votes >= 0;
}
