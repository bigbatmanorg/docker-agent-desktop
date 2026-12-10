// Roadmap 0.8 milestone 18: the pinned tools' lock entries and where their programs go.
import { describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => ({ filesystem: {}, os: {}, app: {}, events: {}, init: () => {}, window: {}, computer: {}, clipboard: {} }));

import lock from '../src/tools.lock.json';
import { assetOf, pinnedToolPath } from '../src/provision/tools.ts';

describe('pinned tools', () => {
  test('every entry has an https GitHub URL of its own project, a sha256 and a program', () => {
    const repo: Record<string, string> = { 'agent-browser': 'vercel-labs/agent-browser', 'agent-desktop': 'vercel-labs/agent-desktop' };
    for (const [key, entry] of Object.entries(lock)) {
      for (const [platform, a] of Object.entries(entry.assets)) {
        expect(a.url.startsWith(`https://github.com/${repo[key]}/releases/download/${entry.tag}/`), `${key} ${platform}`).toBe(true);
        expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(a.program.endsWith('.exe')).toBe(platform === 'win_x64');
        // An archive names the files to take out, the program among them; a plain program is saved under its own name.
        if (a.extract) expect(a.extract.split(',')).toContain(a.program);
        else expect(a.name).toBe(a.program);
      }
    }
  });

  test('programs sit in runtime/<tool>-<tag>/', () => {
    expect(pinnedToolPath('/h', 'agent-browser', 'linux_x64')).toMatch(/runtime[\\/]agent-browser-v0\.45\.0[\\/]agent-browser$/);
    expect(pinnedToolPath('/h', 'agent-desktop', 'win_x64')).toMatch(/agent-desktop-v1\.4\.0[\\/]agent-desktop\.exe$/);
    expect(assetOf('agent-desktop', 'linux_x64').extract).toBe('agent-desktop,agent-desktop-linux-clipboard-owner');
  });
});
