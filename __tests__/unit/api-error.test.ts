import { describe, it, expect } from 'vitest';
import { readApiError } from '@/lib/api-error';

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
