import { describe, it, expect } from 'vitest';
import { loadFailureText, readApiError } from '@/lib/api-error';

describe('readApiError', () => {
  it.each([
    ['the text of a refusal',           '{"error":"Not found"}',       'Not found'],
    ['no error in the answer',          '{"ok":false}',                null],
    ['an error that is not a text',     '{"error":{"code":"P2002"}}',  null],
    ['null',                            'null',                        null],
    ['an answer that is not JSON',      '<html>Bad gateway</html>',    null],
  ])('%s', async (_name, body, expected) => {
    expect(await readApiError(new Response(body, { status: 502 }))).toBe(expected);
  });
});

describe('loadFailureText', () => {
  const COME_BACK = 'TMDb may be unavailable right now. Please try again later.';

  it.each([
    ['a refusal keeps the text of our API',        429, '{"error":"Too many requests. Please try again later."}', 'Too many requests. Please try again later.'],
    ['so does what is not there',                  404, '{"error":"Title is not available"}',                     'Title is not available'],
    ['a failure behind the server: no step named', 502, '{"error":"Failed to fetch collection"}',                 COME_BACK],
    ['the page of a proxy: no status either',      504, '<html>Gateway Timeout</html>',                           COME_BACK],
  ])('%s', async (_name, status, body, expected) => {
    expect(await loadFailureText(new Response(body, { status }))).toBe(expected);
  });
});
