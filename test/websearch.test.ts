// Roadmap 0.8 milestone 19: the SearXNG address in settings, checked like the bridge checks it.
import { describe, expect, test } from 'vitest';
import { parseSearchUrl, searchEnv, searchUrlProblem } from '../src/runtime/websearch.ts';
import { parseSettings } from '../src/stores/settings.ts';

describe('searchUrlProblem', () => {
  test.each(['', '  ', 'https://search.example.org', 'http://127.0.0.1:8888', 'https://h/searx/'])('accepts %j', (u) => expect(searchUrlProblem(u)).toBeNull());
  test.each([
    ['search.example.org', 'Enter the address'],
    ['ftp://h/', 'http:// or https://'],
    ['https://me:secret@h/', 'user name or password'],
    ['https://h/?q=1', '? or #'],
    ['https://h/#x', '? or #'],
  ])('refuses %j', (u, want) => expect(searchUrlProblem(u)).toContain(want));
});

test('parseSearchUrl keeps a usable address only', () => {
  expect(parseSearchUrl(' https://h/ ')).toBe('https://h/');
  expect(parseSearchUrl('https://u:p@h/')).toBe('');
  expect(parseSearchUrl(42)).toBe('');
  expect(parseSearchUrl(undefined)).toBe('');
});

test('settings.json: searchUrl defaults to empty and a bad one is dropped', () => {
  expect(parseSettings('{}').searchUrl).toBe('');
  expect(parseSettings(JSON.stringify({ searchUrl: 'https://search.example.org' })).searchUrl).toBe('https://search.example.org');
  expect(parseSettings(JSON.stringify({ searchUrl: 'https://u:secret@h/' })).searchUrl).toBe('');
});

test('searchEnv sets DOCKER_AGENT_DESKTOP_SEARCH_URL, empty when search is off', () => {
  expect(searchEnv('https://h')).toEqual({ DOCKER_AGENT_DESKTOP_SEARCH_URL: 'https://h' });
  expect(searchEnv('')).toEqual({ DOCKER_AGENT_DESKTOP_SEARCH_URL: '' });
});
