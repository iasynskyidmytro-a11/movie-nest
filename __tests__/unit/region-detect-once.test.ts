import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runRegionDetectionOnce } from '@/lib/region-detect-once';

// ── In-memory Storage stub ────────────────────────────────────────────────────

function makeStorage(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => { store.set(k, v); },
        // peek helpers
        _has:    (k: string) => store.has(k),
        _get:    (k: string) => store.get(k),
        _size:   () => store.size,
    };
}

const KEY = 'regionDetectionRun';

beforeEach(() => {
    vi.clearAllMocks();
});

describe('runRegionDetectionOnce', () => {

    it('sets regionDetectionRun=1 after a successful PATCH', async () => {
        const storage = makeStorage();
        const detect  = () => 'PL';
        const patch   = vi.fn().mockResolvedValue(undefined);

        await runRegionDetectionOnce(storage, detect, patch);

        expect(patch).toHaveBeenCalledOnce();
        expect(patch).toHaveBeenCalledWith('PL');
        expect(storage._get(KEY)).toBe('1');
    });

    it('does NOT set regionDetectionRun when PATCH rejects (network/5xx)', async () => {
        const storage = makeStorage();
        const detect  = () => 'DE';
        const patch   = vi.fn().mockRejectedValue(new Error('Network down'));

        await runRegionDetectionOnce(storage, detect, patch);

        expect(patch).toHaveBeenCalledOnce();
        expect(patch).toHaveBeenCalledWith('DE');
        // Flag must stay unset so the next caller retries.
        expect(storage._has(KEY)).toBe(false);
    });

    it('does NOT throw when PATCH rejects (errors are swallowed)', async () => {
        const storage = makeStorage();
        const patch   = vi.fn().mockRejectedValue(new Error('boom'));

        await expect(
            runRegionDetectionOnce(storage, () => 'FR', patch),
        ).resolves.toBeUndefined();
    });

    it('sets regionDetectionRun=1 when no region can be detected', async () => {
        const storage = makeStorage();
        const detect  = vi.fn().mockReturnValue(null);
        const patch   = vi.fn();

        await runRegionDetectionOnce(storage, detect, patch);

        // Detection is a deterministic mapping over Intl.timezone — won't change
        // inside the same session, so we mark the gate done to avoid re-calling
        // on every MediaDetails open.
        expect(detect).toHaveBeenCalledOnce();
        expect(patch).not.toHaveBeenCalled();
        expect(storage._get(KEY)).toBe('1');
    });

    it('is a no-op when the gate is already set', async () => {
        const storage = makeStorage({ [KEY]: '1' });
        const detect  = vi.fn();
        const patch   = vi.fn();

        await runRegionDetectionOnce(storage, detect, patch);

        // Neither side-effect runs when we've already attempted detection
        // in this session.
        expect(detect).not.toHaveBeenCalled();
        expect(patch).not.toHaveBeenCalled();
        expect(storage._get(KEY)).toBe('1');
    });

    it('retry-after-failure: second call still attempts the PATCH', async () => {
        const storage = makeStorage();
        const detect  = () => 'CZ';
        const patch   = vi.fn()
            .mockRejectedValueOnce(new Error('first call failed'))
            .mockResolvedValueOnce(undefined);

        // First open: PATCH fails, flag stays unset
        await runRegionDetectionOnce(storage, detect, patch);
        expect(storage._has(KEY)).toBe(false);

        // Second open (e.g., user navigates between titles): PATCH retried,
        // succeeds, flag now set
        await runRegionDetectionOnce(storage, detect, patch);
        expect(patch).toHaveBeenCalledTimes(2);
        expect(storage._get(KEY)).toBe('1');
    });
});
