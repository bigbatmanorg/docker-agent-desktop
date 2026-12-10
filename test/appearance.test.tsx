// @vitest-environment jsdom
// Roadmap 0.8 milestone 22: the accent setting, Settings → Appearance and painting the root.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { applyAppearance, isDark } from '../src/ui/appearance.ts';
import { Appearance } from '../src/ui/setup/Appearance.tsx';
import { DEFAULT_SETTINGS, parseSettings, useSettings } from '../src/stores/settings.ts';

afterEach(cleanup);

test('settings.json keeps a known accent and falls back to blue', () => {
  expect(parseSettings(JSON.stringify({ accent: 'teal' })).accent).toBe('teal');
  expect(parseSettings(JSON.stringify({ accent: '#ff0000' })).accent).toBe('blue');
  expect(parseSettings(null).accent).toBe('blue');
});

test('the theme and accent paint the root: class, variables and data attribute', () => {
  const root = document.createElement('html');
  applyAppearance(root, 'dark', 'rose', false);
  expect(root.classList.contains('dark')).toBe(true);
  expect(root.style.getPropertyValue('--accent-h')).toBe('5');
  expect(root.style.getPropertyValue('--chart-1-h')).toBe('5');
  expect(root.dataset.accent).toBe('rose');
  applyAppearance(root, 'system', 'graphite', false);
  expect(root.classList.contains('dark')).toBe(false);
  expect(root.style.getPropertyValue('--accent-c')).toBe('0');
  expect(isDark('system', true)).toBe(true);
  expect(isDark('light', true)).toBe(false);
});

test('Appearance shows the choices as radios and saves a click', () => {
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, theme: 'system', accent: 'blue' } });
  const onSave = vi.fn(async () => {});
  render(<Appearance onSave={onSave} />);
  expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('radio', { name: 'Blue' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getAllByRole('radio')).toHaveLength(3 + 8);
  fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Graphite' }));
  expect(onSave.mock.calls).toEqual([[{ theme: 'dark' }], [{ accent: 'graphite' }]]);
});
