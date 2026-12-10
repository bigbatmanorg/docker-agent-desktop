// Settings → Appearance (roadmap 0.8 milestone 22): System/Light/Dark and the accent presets as
// swatches. A choice is saved to settings.json at once and repaints this window (and, through the
// settings watch, every other window).
import { Check, Palette } from 'lucide-react';
import { ACCENTS, PRESETS, type Accent } from '../../runtime/accent.ts';
import { useSettings } from '../../stores/settings.ts';
import { SettingsSection } from '../kit/misc.tsx';
import { cn } from '../utils.ts';
import type { Theme } from '../appearance.ts';

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export function Appearance({ onSave }: { onSave(patch: { theme?: Theme; accent?: Accent }): Promise<void> }) {
  const theme = useSettings((s) => s.settings.theme);
  const accent = useSettings((s) => s.settings.accent);
  return (
    <SettingsSection icon={<Palette />} title="Appearance">
      <div role="radiogroup" aria-label="Theme" className="inline-flex w-fit rounded-md border border-input p-0.5">
        {THEMES.map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={theme === t.id}
            className={cn('rounded-[5px] px-3 py-1 text-[12px] transition-colors hover:bg-accent', theme === t.id && 'bg-primary text-primary-foreground hover:bg-primary')}
            onClick={() => void onSave({ theme: t.id })}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap gap-2">
        {ACCENTS.map((a) => {
          const p = PRESETS[a];
          return (
            <button key={a} type="button" role="radio" aria-checked={accent === a} aria-label={p.label} title={p.label}
              className="flex size-7 items-center justify-center rounded-full border-2 border-transparent transition-transform hover:scale-110 aria-checked:border-foreground"
              style={{ background: `oklch(0.55 ${0.17 * p.chroma} ${p.hue})` }}
              onClick={() => void onSave({ accent: a })}>
              {accent === a ? <Check className="size-4 text-white" /> : null}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">The accent tints buttons, links, focus rings and selections in every window.</p>
    </SettingsSection>
  );
}
