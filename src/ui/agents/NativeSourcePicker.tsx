import { useState } from 'react';
import { pickFiles } from '../../platform/dialogs.ts';
import { isConfigFile, ORIGIN_LABEL, type NativeAlias, type NativeSelection } from '../../runtime/native-source.ts';
import { useAgentControl } from '../../stores/agents.ts';
import { Button } from '../kit/button.tsx';

const MODE_LABEL: Record<NativeSelection['mode'], string> = { auto: 'Discover', file: 'Selected file', alias: 'CLI alias', bundled: 'Bundled' };

/**
 * Where the folder's agents come from (COMPLETION P0.2): Discover follows the CLI (project file,
 * then the CLI "default" alias, then Docker Agent's bundled agents), Open file loads one YAML/HCL in place,
 * Bundled forces Docker Agent's agents. Shows what is loaded and what discovery skipped; stays usable when
 * the runtime failed to start, so another source can be chosen.
 */
export function NativeSourcePicker() {
  const control = useAgentControl();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [aliases, setAliases] = useState<NativeAlias[] | null>(null);
  if (!control?.setNativeSelection) return null;
  const showAliases = async () => {
    if (aliases) return setAliases(null);
    setError('');
    try { setAliases(await control.listAliases!()); }
    catch (e) { setError(`Could not read the CLI aliases: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const apply = async (choice: NativeSelection) => {
    setBusy(true); setError('');
    try { await control.setNativeSelection!(choice); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const pick = async () => {
    try { const files = await pickFiles('Select one Docker Agent YAML or HCL file');
      if (!files.length) return;
      if (files.length !== 1 || !isConfigFile(files[0]!)) throw new Error('Select exactly one YAML or HCL file.');
      await apply({ mode: 'file', path: files[0]! });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const mode = control.nativeSelection?.mode ?? 'auto';
  const origin = control.nativeOrigin;
  const notes = control.nativeNotes ?? [];
  return <section className="space-y-1.5 rounded-md border p-2 text-xs" aria-label="Agent configuration source">
    <div className="flex items-center justify-between font-semibold">
      <span>Configuration source</span>
      <span className="font-normal text-muted-foreground" title="Current choice">{MODE_LABEL[mode]}</span>
    </div>
    <div className="break-all text-muted-foreground" title={control.nativeFile ?? ''}>
      {origin && control.nativeFile ? <span className="font-medium text-foreground">{ORIGIN_LABEL[origin]}: </span> : null}
      {control.nativeFile ?? 'Bundled agents (fallback)'}
    </div>
    {notes.length ? <details className="text-muted-foreground">
      <summary className="cursor-pointer">How it was chosen</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4" aria-label="Discovery notes">{notes.map((n, i) => <li key={i} className="break-words">{n}</li>)}</ul>
    </details> : null}
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant={mode === 'auto' ? 'default' : 'outline'} disabled={busy} onClick={() => void apply({ mode: 'auto' })}>Discover</Button>
      <Button size="sm" variant={mode === 'file' ? 'default' : 'outline'} disabled={busy} onClick={() => void pick()}>Open file</Button>
      {control.listAliases ? <Button size="sm" variant={mode === 'alias' ? 'default' : 'outline'} disabled={busy} aria-expanded={!!aliases} onClick={() => void showAliases()}>CLI alias</Button> : null}
      <Button size="sm" variant={mode === 'bundled' ? 'default' : 'outline'} disabled={busy} onClick={() => void apply({ mode: 'bundled' })}>Bundled</Button>
    </div>
    {aliases ? <div aria-label="CLI aliases" className="space-y-1 rounded border p-1.5">
      {aliases.length === 0 ? <div className="text-muted-foreground">The CLI has no aliases. Add one with <code>docker-agent alias add &lt;name&gt; &lt;file&gt;</code>.</div> : null}
      {aliases.map((a) => {
        const usable = a.local && isConfigFile(a.path);
        const current = control.nativeSelection?.mode === 'alias' && control.nativeSelection.name === a.name;
        return <div key={a.name} className="flex items-center gap-2">
          <Button size="sm" variant={current ? 'default' : 'outline'} disabled={busy || !usable} onClick={() => { setAliases(null); void apply({ mode: 'alias', name: a.name }); }}>{a.name}</Button>
          <span className="min-w-0 flex-1 break-all text-muted-foreground">{usable ? a.path : `${a.path} (registry reference: use the CLI)`}</span>
        </div>;
      })}
    </div> : null}
    {busy ? <div className="text-muted-foreground" role="status">Restarting the runtime…</div> : null}
    {error ? <div role="alert" className="whitespace-pre-wrap break-words text-destructive">{error}</div> : null}
  </section>;
}
