// What is checked in the details of a title, a franchise or a person before a
// row is written from them. A wrong answer - about another id, or an empty one -
// would replace good data, or make a row under a number nobody asked for. Both
// checks throw: nothing is written then and no date moves.
//
// Not a validation of every field or of every answer: `types/tmdb.ts` says what
// is checked and what is relied on.

/** Throws unless the answer is about the id it was asked for. */
export function assertAnswerIsFor(
  what: string,
  id: number,
  answer: { id?: unknown } | null | undefined,
): void {
  const got = answer?.id;
  if (got !== id) {
    throw new Error(`TMDb answer for ${what} ${id} is about ${typeof got === 'number' ? got : 'no id'}`);
  }
}

/** Throws unless the answer names what it is about. */
export function assertHasName(what: string, id: number, name: unknown): asserts name is string {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error(`TMDb answer for ${what} ${id} has no name`);
  }
}
