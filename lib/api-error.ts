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

/**
 * What a window shows when its data could not be loaded. The text of our API
 * for a refusal or something that is not there. A 502 is a failure behind our
 * server, TMDb as a rule, and its text only names the step that failed: the user
 * is told to come back instead, as when there is no text at all. Reads the body.
 */
export async function loadFailureText(res: Response): Promise<string> {
  const text = res.status === 502 ? null : await readApiError(res);
  return text ?? 'TMDb may be unavailable right now. Please try again later.';
}
