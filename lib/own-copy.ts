/**
 * The same text in memory of its own. A piece that is cut out of a long text keeps
 * the whole of it in memory, and so does a text put together from such pieces. So
 * what is kept of an error is copied: its message and its stack can be of any size.
 */
export const ownCopy = (text: string): string => Buffer.from(text).toString();
