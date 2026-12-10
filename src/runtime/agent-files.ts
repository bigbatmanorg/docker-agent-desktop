// Agent files managed from the Agents screen (roadmap 0.3 milestone 3): names, the templates of
// "New agent", where "Customize" copies to, and the per-folder default agent. YAML stays the format
// and is edited as text; Docker Agent writes only whole files.

export type AgentKind = 'single' | 'team';
export type AgentLocation = 'global' | 'project';

/** File-name safe on Linux and Windows; at most 64 characters. */
export const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Why a name cannot be used for a new agent file, or null. */
export function agentNameProblem(name: string, existing: string[]): string | null {
  if (!AGENT_NAME.test(name)) return 'Use letters, digits, "-" and "_" only (up to 64, starting with a letter or digit).';
  if (RESERVED.test(name)) return `"${name}" is a reserved file name on Windows.`;
  if (existing.some((e) => e.toLowerCase() === name.toLowerCase())) return `An agent named "${name}" already exists.`;
  return null;
}

/** One line of YAML for a string value (JSON strings are valid YAML double-quoted scalars). */
const yamlString = (s: string) => JSON.stringify(s.replace(/[\r\n]+/g, ' ').trim());

/** The file "New agent" writes, based on the built-in assistant and team. */
export function agentTemplate(name: string, description: string, kind: AgentKind): string {
  const head = `# ${name}: created with Docker Agent. Edit freely; this file is used as it is.\n# \`model: auto\` uses the provider and model chosen in Docker Agent's settings.\n`;
  const desc = yamlString(description || name);
  if (kind === 'single') {
    return `${head}agents:
  root:
    model: auto
    description: ${desc}
    instruction: |
      You are a capable, concise assistant working in the folder the user opened.

      - Explore before you act: list and read the relevant files instead of assuming.
      - Say in one line what you are about to do before you change files or run commands.
      - Make the smallest change that solves the task.
      - Use the shell that the environment information names; do not assume bash.
      - Finish with a short summary of what changed.
    add_environment_info: true
    hooks:
      turn_start:
        - type: command
          command: docker-agent-desktop-mcp instructions
          timeout: 10
    toolsets:
      - type: filesystem
      - type: shell
      - type: todo
`;
  }
  return `${head}agents:
  root:
    model: auto
    description: ${desc}
    instruction: |
      You lead a small team working in the folder the user opened.

      - For small work, do it yourself. For larger work, write a todo list and delegate:
        \`worker\` implements and tests, \`reviewer\` checks a change without editing it.
      - Give each delegate a complete brief; they do not see this conversation.
      - Check what comes back before you rely on it.
      - Finish with a short summary: what changed, what was verified, what is left.
    sub_agents:
      - worker
      - reviewer
    add_environment_info: true
    hooks:
      turn_start:
        - type: command
          command: docker-agent-desktop-mcp instructions
          timeout: 10
    toolsets:
      - type: filesystem
      - type: shell
      - type: todo

  worker:
    model: auto
    description: Implements a described change and tests it
    instruction: |
      You receive a self-contained task. Read the relevant files first, make a small focused
      change, run the tests or the program to verify it, and report what you changed and ran.
    add_environment_info: true
    toolsets:
      - type: filesystem
      - type: shell

  reviewer:
    model: auto
    description: Reviews a change without editing files
    instruction: |
      You review changes and do not modify files. Report findings most serious first, each with
      file and line, why it is a problem, and a concrete fix.
    add_environment_info: true
    toolsets:
      - type: filesystem
`;
}

/** The folder for an agent file of that location. */
export function agentsDir(location: AgentLocation, home: string, folder: string, join: (...p: string[]) => string): string {
  return location === 'global' ? join(home, 'agents') : join(folder, '.docker-agent-desktop', 'agents');
}

/** Where "Customize" may copy an agent from a layer: a built-in to either, a global one to the folder. */
export function customizeTargets(source: 'built-in' | 'global' | 'project'): AgentLocation[] {
  return source === 'built-in' ? ['project', 'global'] : source === 'global' ? ['project'] : [];
}

/** projects/<key>/project.json: { "defaultAgent": "<name>" } for this folder. */
export function parseProjectDefault(text: string | null): string | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as { defaultAgent?: unknown };
    return typeof v?.defaultAgent === 'string' && v.defaultAgent ? v.defaultAgent : null;
  } catch {
    return null;
  }
}

/** The default agent of this folder: the folder's own if it exists, otherwise the global one. */
export function effectiveDefault(folderDefault: string | null, globalDefault: string, names: string[]): string {
  return folderDefault && names.includes(folderDefault) ? folderDefault : names.includes(globalDefault) ? globalDefault : names[0] ?? globalDefault;
}

/** The first description line of each agent in a YAML text (for the list before a restart). */
export function descriptionOf(yamlText: string): string | null {
  const m = /^\s{2,4}description:\s*(.+)$/m.exec(yamlText);
  if (!m) return null;
  const v = m[1]!.trim();
  try {
    return v.startsWith('"') ? (JSON.parse(v) as string) : v.replace(/^'(.*)'$/, '$1');
  } catch {
    return v;
  }
}

/** Whether this folder's own agents (`<folder>/.docker-agent-desktop/agents`) may be used: project.json `projectAgents`. */
export type ProjectAgentsChoice = 'allow' | 'deny';

export function parseProjectAgents(text: string | null): ProjectAgentsChoice | null {
  if (!text) return null;
  try {
    const v = (JSON.parse(text) as { projectAgents?: unknown })?.projectAgents;
    return v === 'allow' || v === 'deny' ? v : null;
  } catch {
    return null;
  }
}

/**
 * What the start does with a folder's own agents (review S2): a repository can ship agent files
 * that replace the default agent and run commands through hooks, so they are used only after the
 * user said yes once for this folder.
 */
export function projectAgentsStep(names: string[], stored: ProjectAgentsChoice | null): 'none' | 'ask' | 'use' | 'skip' {
  if (!names.length) return 'none';
  if (stored === null) return 'ask';
  return stored === 'allow' ? 'use' : 'skip';
}

/** Agent names (file names without .yaml/.yml) among the file names of a layer folder. */
export function agentNamesOf(files: string[]): string[] {
  return files.flatMap((f) => {
    const m = /^(.+)\.(ya?ml)$/i.exec(f);
    return m ? [m[1]!] : [];
  });
}

/** `instruction_file: [a, b]` (or one path) of an agent file's text, in order. */
export function instructionFiles(yaml: string): string[] {
  const out: string[] = [];
  for (const m of yaml.matchAll(/^\s+instruction_file:\s*(.+)$/gm)) {
    const v = m[1]!.trim();
    const list = v.startsWith('[') ? v.replace(/^\[|\]$/g, '').split(',') : [v];
    for (const x of list) if (x.trim()) out.push(x.trim().replace(/^["']|["']$/g, ''));
  }
  return [...new Set(out)];
}
