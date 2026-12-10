import { create } from 'zustand';
import type { AgentSource } from '../runtime/staging.ts';

export type StartupPhase = 'folder' | 'provision' | 'provider' | 'starting' | 'running' | 'error';

export interface AgentSummary { name: string; description: string; source: AgentSource }

export interface StartupState {
  phase: StartupPhase;
  step: string;
  progress: { received: number; total: number } | null;
  error: string | null;
  folder: string | null;
  folderProblem: string | null;
  recentFolders: string[];
  tag: string | null;
  agents: AgentSummary[];
  /** Provider setup opened from the gear button while running. */
  setupOpen: boolean;
  savedKeys: Set<string>;
  set(partial: Partial<StartupState>): void;
}

export const useStartup = create<StartupState>((set) => ({
  phase: 'starting',
  step: 'Starting…',
  progress: null,
  error: null,
  folder: null,
  folderProblem: null,
  recentFolders: [],
  tag: null,
  agents: [],
  setupOpen: false,
  savedKeys: new Set(),
  set: (partial) => set(partial),
}));
