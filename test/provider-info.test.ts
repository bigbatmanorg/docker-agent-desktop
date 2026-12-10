// Roadmap 0.8 milestone 23 step 2: every generated catalog entry has gallery info, so a docker-agent
// update cannot add a provider silently; the gallery's tiles, groups and search.
import { describe, expect, test } from 'vitest';
import { EXTRA_ROUTES, galleryTiles, GROUPS, listBaseUrl, PROVIDER_INFO, providerInfo, searchTiles } from '../src/runtime/provider-info.ts';
import { CATALOG_PROVIDERS } from '../src/runtime/providers.generated.ts';

describe('provider info', () => {
  test('every catalog entry has info, and no info is left without an entry', () => {
    const names = CATALOG_PROVIDERS.map((p) => p.name);
    expect(names.filter((n) => !PROVIDER_INFO[n]), 'add these to src/runtime/provider-info.ts').toEqual([]);
    expect(Object.keys(PROVIDER_INFO).filter((n) => !names.includes(n))).toEqual([]);
  });

  test.each(Object.entries(PROVIDER_INFO))('%s: https links, a known group, and a list kind that fits its catalog entry', (name, info) => {
    expect(info.label.trim()).not.toBe('');
    expect(info.description.length).toBeLessThanOrEqual(140);
    expect(info.docsUrl).toMatch(/^https:\/\/docs\.docker\.com\/ai\/docker-agent\/providers\/[a-z-]+\/$/);
    if (info.keyUrl) expect(info.keyUrl).toMatch(/^https:\/\//);
    expect(GROUPS.map((g) => g.id)).toContain(info.group);
    const c = CATALOG_PROVIDERS.find((p) => p.name === name)!;
    // A key provider has a key variable; a provider whose address needs values lists nothing by itself.
    if (info.setup === 'key') expect(c.envVars.length).toBeGreaterThan(0);
    if (info.list !== 'none' && !info.fields?.includes('baseUrl')) expect(listBaseUrl(name), name).not.toBeNull();
    if (c.requiresConfiguration || String(c.baseUrl).includes('${')) expect(info.setup).toBe('fields');
  });

  test('the gallery: every catalog entry and route once, groups in order, Custom endpoint and Advanced last', () => {
    const tiles = galleryTiles();
    expect(tiles).toHaveLength(CATALOG_PROVIDERS.length + EXTRA_ROUTES.length + 2);
    expect(new Set(tiles.map((t) => t.id)).size).toBe(tiles.length);
    expect(tiles.slice(-2).map((t) => t.id)).toEqual(['custom', 'environment']);
    const order = tiles.slice(0, -2).map((t) => GROUPS.findIndex((g) => g.id === t.info.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(providerInfo('vertex')?.setup).toBe('cloud');
  });

  test('search matches name, id, description and group, case ignored', () => {
    const tiles = galleryTiles();
    expect(searchTiles(tiles, '').length).toBe(tiles.length);
    expect(searchTiles(tiles, 'GROQ').map((t) => t.id)).toEqual(['groq']);
    expect(searchTiles(tiles, 'kimi').map((t) => t.id)).toContain('moonshotai');
    expect(searchTiles(tiles, 'on this computer').map((t) => t.id)).toEqual(expect.arrayContaining(['ollama', 'dmr', 'lmstudio', 'vllm', 'localai']));
    expect(searchTiles(tiles, 'no such provider')).toEqual([]);
  });

  test('the list address: the own value, else the catalog address, never a template', () => {
    expect(listBaseUrl('groq')).toBe('https://api.groq.com/openai/v1');
    expect(listBaseUrl('ollama', { baseUrl: 'http://192.0.2.5:11434/v1' })).toBe('http://192.0.2.5:11434/v1');
    expect(listBaseUrl('cloudflare-workers-ai')).toBeNull();
    expect(listBaseUrl('amazon-bedrock')).toBeNull();
  });
});

test('GUI finding (milestone 23): a group name does not match Custom endpoint or Advanced', () => {
  expect(searchTiles(galleryTiles(), 'on this computer').map((t) => t.id)).not.toContain('environment');
});
