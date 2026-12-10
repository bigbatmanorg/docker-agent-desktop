// Shared by the Tools and MCP servers sections of the Agents screen (1.2 M1): one tool with its
// details, and the explicit discovery of an agent's tools.
import { Wrench } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { log } from '../../log.ts';
import { readText } from '../../platform/fs.ts';
import { listToolsets } from '../../runtime/agent-ops.ts';
import { schemaParams, textHash, type Discovery, type ToolInfo } from '../../runtime/tools.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { discoverTools, discoveryFor, useToolDiscovery } from '../../stores/tool-discovery.ts';
import { Badge } from '../kit/badge.tsx';
import { CodeBlock } from '../Markdown.tsx';
import { engine, stagedPath } from './engine.ts';

export function ToolHints({ t }: { t: ToolInfo }) {
  return (
    <>
      {t.annotations?.readOnlyHint ? <Badge variant="outline" className="text-[10px]">read-only</Badge> : null}
      {t.annotations?.destructiveHint ? <Badge variant="outline" className="text-[10px] text-warning">destructive</Badge> : null}
    </>
  );
}

/** A tool as a collapsed row; opening it shows the description, hints and parameters. */
export function ToolRow({ t }: { t: ToolInfo }) {
  const params = schemaParams(t.parameters);
  return (
    <li>
      <details className="group rounded px-1 hover:bg-accent/50 open:bg-accent/30">
        <summary className="flex cursor-default list-none items-center gap-2 py-0.5" aria-label={`Tool ${t.name}`}>
          <Wrench className="size-3 shrink-0 text-muted-foreground" />
          <span className="font-mono">{t.name}</span>
          <ToolHints t={t} />
          <span className="min-w-0 truncate text-muted-foreground group-open:hidden">{t.description}</span>
        </summary>
        <div className="flex flex-col gap-1.5 py-1 pl-5" aria-label={`Details of ${t.name}`}>
          {t.annotations?.title ? <span className="font-medium">{t.annotations.title}</span> : null}
          {t.description ? <p className="whitespace-pre-wrap">{t.description}</p> : <p className="text-muted-foreground">No description.</p>}
          {t.annotations ? (
            <p className="text-[11px] text-muted-foreground">
              Hints from the tool (they describe it, they do not grant or limit anything): {[
                t.annotations.readOnlyHint !== undefined && (t.annotations.readOnlyHint ? 'read-only' : 'may change things'),
                t.annotations.destructiveHint && 'destructive',
                t.annotations.idempotentHint && 'repeatable',
                t.annotations.openWorldHint && 'reaches outside services',
              ].filter(Boolean).join(', ') || 'none'}
            </p>
          ) : null}
          {t.schemaTooLarge ? (
            <p className="text-muted-foreground">Its parameters are too large to show here.</p>
          ) : params.length ? (
            <table className="w-full text-left text-[11px]" aria-label={`Parameters of ${t.name}`}>
              <tbody>
                {params.map((p) => (
                  <tr key={p.name} className="align-top">
                    <td className="pr-2 font-mono">{p.name}{p.required ? '' : '?'}</td>
                    <td className="pr-2 text-muted-foreground">{p.type}</td>
                    <td>{p.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-muted-foreground">No parameters.</p>
          )}
          {t.parameters || t.outputSchema !== undefined ? (
            <details>
              <summary className="cursor-default text-[11px] text-muted-foreground">Raw schema</summary>
              <CodeBlock code={JSON.stringify({ parameters: t.parameters ?? null, outputSchema: t.outputSchema ?? null }, null, 2)} lang="json" />
            </details>
          ) : null}
        </div>
      </details>
    </li>
  );
}

export interface StagedDiscovery {
  /** The last discovery of the staged file as it is now, or null. */
  discovery: Discovery | null;
  running: boolean;
  /** Why discovery cannot run, or null. */
  blocked: string | null;
  discover(): Promise<void>;
}

/**
 * The discovery of `agent` as staged for the folder's runtime. Opening a view only reads the staged
 * file (to know whether a kept result still fits it); `discover` runs docker-agent.
 */
export function useStagedDiscovery(control: AgentControl | null, agent: string, reread: unknown, native?: string | null): StagedDiscovery {
  const file = control ? stagedPath(control, agent, native) : null;
  const [hash, setHash] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const read = useCallback(async (): Promise<string | null> => {
    if (!file) return null;
    try {
      const h = textHash(await readText(file));
      setHash(h);
      setBlocked(null);
      return h;
    } catch {
      setHash(null);
      setBlocked('The agent is not staged for this folder yet; wait for its runtime to start.');
      return null;
    }
  }, [file]);
  useEffect(() => {
    void read();
  }, [read, reread]);
  const discovery = useToolDiscovery((s) => discoveryFor(s, file, hash));
  const running = useToolDiscovery((s) => !!(file && s.running[file]));
  const discover = async () => {
    if (!control || !file) return;
    const h = await read();
    if (!h) return;
    await discoverTools(file, h, async () => listToolsets(control.bridge, { ...(await engine(control)), file }));
    await log(`tools: discovered the tools of ${agent}`);
  };
  return { discovery, running, blocked: control ? blocked : 'The runtime of this folder is not running.', discover };
}

/** "Discovered at 10:31" / failure text for a discovery. */
export function discoveryLine(d: Discovery): string {
  const at = new Date(d.at).toLocaleTimeString();
  if (d.state === 'done') return `Discovered at ${at}.`;
  if (d.state === 'timeout') return `Discovery at ${at} took too long and was stopped.`;
  return `Discovery at ${at} failed.`;
}
