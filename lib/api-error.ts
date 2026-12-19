/**
 * The text our own API gives with a refusal (`{ error: string }`), or null
 * when the answer carries none: not JSON (a proxy's error page), no body, or
 * an `error` that is not a text. Reads the body, so it is called once.
 */
export async function readApiError(res: Response): Promise<string | null> {
  const body: unknown = await res.json().catch(() => null);
  if (typeof body !== 'object' || body === null || !('error' in body)) return null;
  return typeof body.error === 'string' ? body.error : null;
}
