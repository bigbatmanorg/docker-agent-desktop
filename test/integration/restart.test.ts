// Roadmap 0.4 milestone 2 (review U3): every restart goes through guardedRestart, which asks while
// a turn runs. Against the real docker-agent: answering "cancel" leaves the running turn alone.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { guardedRestart } from '../../src/runtime/restart.ts';
import { haveRuntime, startHarness, type Harness } from './harness.ts';

describe.skipIf(!haveRuntime)('restarting while a turn runs', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'restart' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  it('Reload agents during [[slow3]] asks first; cancel keeps the turn', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'mock', messages: [{ role: 'user', content: '[[slow3]] go' }] });
    let asked = 0;
    let restarted = 0;
    const r = await guardedRestart({
      running: () => t.active,
      ask: async () => {
        asked++;
        return false;
      },
      restart: async () => {
        restarted++;
        return null;
      },
    });
    expect(r).toBe('cancelled');
    expect(asked).toBe(1);
    expect(restarted).toBe(0);
    expect(t.active).toBe(true);
    await t.finished;
    expect(t.state.status).toBe('finished');
    // With no turn running it restarts without asking.
    const again = await guardedRestart({ running: () => t.active, ask: async () => { asked++; return false; }, restart: async () => { restarted++; return null; } });
    expect(again).toBeNull();
    expect(asked).toBe(1);
    expect(restarted).toBe(1);
  }, 30_000);
});
