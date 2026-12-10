// One docker-agent run with a folder runtime's environment, and the agent file that runtime loads.
// Shared by the MCP, Tools and Skills sections of the Agents screen.
import { hostPid } from '../../platform/env.ts';
import { exists } from '../../platform/fs.ts';
import { join } from '../../platform/paths.ts';
import { engineRun, type EngineRun } from '../../runtime/agent-ops.ts';
import { engineEnv, engineSetup } from '../../runtime/engine-config.ts';
import { stagedAgentsDir } from '../../runtime/staging.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { useSettings } from '../../stores/settings.ts';

export async function engine(control: AgentControl): Promise<EngineRun> {
  return engineRun(control.home, control.runtime, engineEnv(control.home, engineSetup(useSettings.getState().settings)), control.folder);
}

/**
 * The agent file the folder's runtime loads: a native configuration in place (`file`), otherwise
 * the staged copy of the agent (it may not exist yet).
 */
export function stagedPath(control: AgentControl, agent: string, file?: string | null): string {
  if (file) return file;
  return join(stagedAgentsDir(control.projectDir, hostPid()), `${agent}.yaml`);
}

/** The agent file as staged for the folder's runtime (what docker-agent actually loads). */
export async function stagedFile(control: AgentControl, agent: string, file?: string | null): Promise<string> {
  const f = stagedPath(control, agent, file);
  if (!(await exists(f))) throw new Error('The agent is not staged for this folder yet; start its runtime first.');
  return f;
}
