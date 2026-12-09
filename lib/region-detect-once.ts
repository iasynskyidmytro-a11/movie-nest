// Runs the region auto-detect once per session. The flag is set only after a
// successful PATCH, so a failed one is retried by the next caller. A module
// of its own so this failure path is unit-testable without MediaDetails.

const STORAGE_KEY = 'regionDetectionRun';

export async function runRegionDetectionOnce(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  detect: () => string | null,
  patchRegion: (region: string) => Promise<void>,
): Promise<void> {
  if (storage.getItem(STORAGE_KEY) === '1') return;

  const detected = detect();
  if (!detected) {
    // Nothing to retry — detection is a deterministic mapping over the
    // browser timezone and won't change inside the same session. Set the
    // flag so we don't redo the no-op check on every MediaDetails open.
    storage.setItem(STORAGE_KEY, '1');
    return;
  }

  try {
    await patchRegion(detected);
    storage.setItem(STORAGE_KEY, '1');
  } catch {
    // PATCH failed — leave the flag unset so the next call retries.
    // Watch-providers fetched after this will use whatever region the
    // server currently has (typically the account default).
  }
}
