// Read-modify-write of one JSON file by two interleaved writers (roadmap 0.3 milestone 1, A2).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { LockTimeoutError, STALE_MS, withFileLock, type LockFs } from '../src/runtime/filelock.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The same primitives the app uses, on Node's fs: mkdir fails when the folder exists. */
const nodeFs: LockFs = {
  async tryCreate(p) {
    try {
      mkdirSync(p);
      return true;
    } catch {
      return false;
    }
  },
  async writeOwner(p, owner) {
    writeFileSync(join(p, 'owner'), owner);
  },
  async readOwner(p) {
    try {
      return readFileSync(join(p, 'owner'), 'utf8');
    } catch {
      return null;
    }
  },
  async ageMs(p) {
    try {
      return Date.now() - statSync(p).mtimeMs;
    } catch {
      return null;
    }
  },
  async rename(from, to) {
    try {
      renameSync(from, to);
      return true;
    } catch {
      return false;
    }
  },
  async remove(p) {
    rmSync(p, { recursive: true, force: true });
  },
  sleep,
};

/** A lock folder left by a window that died: owner "dead", 10 s old. */
function staleLock(file: string): void {
  const lock = `${file}.lock`;
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner'), 'dead');
  const old = new Date(Date.now() - STALE_MS - 5_000);
  utimesSync(lock, old, old);
}

/** Adds key to the JSON object in file, with a pause between read and write (another window). */
async function addKey(file: string, key: string): Promise<void> {
  const obj = JSON.parse(readFileSync(file, 'utf8')) as Record<string, boolean>;
  await sleep(30);
  obj[key] = true;
  writeFileSync(file, JSON.stringify(obj));
}

describe('file lock', () => {
  test('without the lock, interleaved writers lose an update (the defect)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-lock-'));
    const file = join(dir, 'chats.json');
    writeFileSync(file, '{}');
    await Promise.all([addKey(file, 'a'), addKey(file, 'b')]);
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toHaveLength(1);
  });

  test('with the lock, both updates survive and the lock is released', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-lock-'));
    const file = join(dir, 'chats.json');
    writeFileSync(file, '{}');
    await Promise.all(['a', 'b', 'c', 'd'].map((k) => withFileLock(nodeFs, file, () => addKey(file, k))));
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(await nodeFs.ageMs(`${file}.lock`)).toBeNull();
  });

  test('the lock is released when the update throws', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-lock-'));
    const file = join(dir, 'settings.json');
    await expect(withFileLock(nodeFs, file, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await nodeFs.ageMs(`${file}.lock`)).toBeNull();
  });

  test('a lock older than 5 s is stale and taken over; a fresh one is waited for', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-lock-'));
    const file = join(dir, 'settings.json');
    staleLock(file);
    expect(await withFileLock(nodeFs, file, async () => 'ran')).toBe('ran');
    expect(existsSync(`${file}.lock`)).toBe(false);
    mkdirSync(`${file}.lock`);
    await expect(withFileLock(nodeFs, file, async () => 'ran', 50)).rejects.toThrow(/locked by another Docker Agent window/);
  });

  test('two writers that both see a stale lock do not both enter (B2a)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-lock-'));
    const file = join(dir, 'chats.json');
    writeFileSync(file, '{}');
    staleLock(file);
    // Both writers look at the stale lock before either acts; the second one acts 15 ms later,
    // when the first has already taken the lock.
    let seen = 0;
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    const writer = (late: boolean): LockFs => ({
      ...nodeFs,
      async ageMs(p) {
        const a = await nodeFs.ageMs(p);
        if (a !== null && a > STALE_MS && seen < 2) {
          if (++seen === 2) release();
          await both;
          if (late) await sleep(15);
        }
        return a;
      },
    });
    await Promise.all([
      withFileLock(writer(false), file, () => addKey(file, 'a')),
      withFileLock(writer(true), file, () => addKey(file, 'b')),
    ]);
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).sort()).toEqual(['a', 'b']);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test('a holder whose lock was broken does not remove the lock of the new holder (B2b)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-lock-'));
    const file = join(dir, 'chats.json');
    let bInside = false;
    let bDone!: () => void;
    const bMayLeave = new Promise<void>((r) => (bDone = r));
    const a = withFileLock(nodeFs, file, async () => {
      // A takes so long that its lock looks stale; B breaks it and enters.
      const old = new Date(Date.now() - STALE_MS - 5_000);
      utimesSync(`${file}.lock`, old, old);
      const b = withFileLock(nodeFs, file, async () => {
        bInside = true;
        await bMayLeave;
      });
      while (!bInside) await sleep(5);
      return { b };
    });
    const { b } = await a; // A has left: its finally ran while B was inside.
    expect(existsSync(`${file}.lock`)).toBe(true);
    bDone();
    await b;
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test('a stale lock that cannot be removed times out instead of spinning (B2c)', async () => {
    let sleeps = 0;
    const stuck: LockFs = {
      tryCreate: async () => false,
      writeOwner: async () => {},
      readOwner: async () => 'dead',
      ageMs: async () => STALE_MS + 1_000,
      rename: async () => false,
      remove: async () => {
        throw new Error('access denied');
      },
      sleep: async (ms) => {
        sleeps++;
        await sleep(Math.min(ms, 5));
      },
    };
    await expect(withFileLock(stuck, '/x/settings.json', async () => 'ran', 100)).rejects.toBeInstanceOf(LockTimeoutError);
    expect(sleeps).toBeGreaterThan(0);
  }, 2_000);
});
