// Light/dark and the accent preset on the document root (roadmap 0.8 milestone 22). The window
// calls it at start, on every settings change of its own, on a settings.json change made by
// another window, and when the system scheme changes while the theme is "system".
import { accentVars, type Accent } from '../runtime/accent.ts';

export type Theme = 'system' | 'light' | 'dark';

export function isDark(theme: Theme, systemDark: boolean): boolean {
  return theme === 'dark' || (theme === 'system' && systemDark);
}

export function applyAppearance(root: HTMLElement, theme: Theme, accent: Accent, systemDark: boolean): void {
  root.classList.toggle('dark', isDark(theme, systemDark));
  for (const [k, v] of Object.entries(accentVars(accent))) root.style.setProperty(k, v);
  root.dataset.accent = accent;
}
