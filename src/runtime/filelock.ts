// A lock file per target for read-modify-write of shared JSON files (chats.json, settings.json,
// project.json) that several Docker Agent windows change. The lock is `<file>.lock`, a folder: creating a
// folder fails when it exists, on Linux and on Windows, so exactly one window gets it. The holder
// writes a random owner id into `<lock>/owner` (review B2):
// - a lock older than 5 s belongs to a window that died while holding it. It is broken by renaming
//   it aside (one window wins the rename) and checking that the renamed lock is still the stale
//   one that was looked at; a fresh lock taken in between is put back;
// - on release a window removes the lock only while it is still its own (same rename-and-check),
//   so a holder whose lock was broken never removes the next holder's lock;
// - the timeout is checked on every round and every failed attempt sleeps, so a lock that cannot
//   be removed ends in LockTimeoutError instead of a busy loop.

export interface LockFs {
  /** Creates the folder; true when this call created it, false when it already exists. */
  tryCreate(path: string): Promise<boolean>;
  /** Writes the owner id into the lock folder. */
  writeOwner(lock: string, owner: string): Promise<void>;
  /** The owner id in the lock folder, or null (missing lock or no owner file). */
  readOwner(lock: string): Promise<string | null>;
  /** Milliseconds since the lock was created, or null when it does not exist. */
  ageMs(path: string): Promise<number | null>;
  /** Renames a folder; false when it failed (for example another window renamed it first). */
  rename(from: string, to: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export const STALE_MS = 5_000;

export class LockTimeoutError extends Error {}

const randomId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Moves `lock` aside and removes it if its owner is still `expected`; otherwise puts it back.
 * True when the lock was removed.
 */
async function takeAway(fs: LockFs, lock: string, expected: string | null): Promise<boolean> {
  const aside = `${lock}.gone-${randomId()}`;
  if (!(await fs.rename(lock, aside))) return false;
  const owner = await fs.readOwner(aside);
  if (owner !== expected) {
    // Not the lock we meant: give it back to its holder.
    if (!(await fs.rename(aside, lock))) await fs.remove(aside).catch(() => {});
    return false;
  }
  await fs.remove(aside).catch(() => {});
  return true;
}

/** Runs fn while holding `<target>.lock`. Waits up to waitMs for another holder. */
export async function withFileLock<T>(fs: LockFs, target: string, fn: () => Promise<T>, waitMs = 10_000): Promise<T> {
  const lock = `${target}.lock`;
  const owner = randomId();
  const until = Date.now() + waitMs;
  for (let i = 0; ; i++) {
    if (await fs.tryCreate(lock)) {
      await fs.writeOwner(lock, owner).catch(() => {});
      break;
    }
    // Owner first, then age: if the lock changes in between, its age is the new (fresh) one.
    const seen = await fs.readOwner(lock);
    const age = await fs.ageMs(lock);
    if (age !== null && age > STALE_MS && (await takeAway(fs, lock, seen))) continue;
    if (Date.now() > until) throw new LockTimeoutError(`${target} is locked by another Docker Agent window`);
    await fs.sleep(Math.min(20 + 10 * i, 100) + Math.floor(Math.random() * 20));
  }
  try {
    return await fn();
  } finally {
    await takeAway(fs, lock, owner).catch(() => false);
  }
}
