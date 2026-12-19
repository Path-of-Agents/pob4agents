// SPDX-License-Identifier: GPL-3.0-only

/** An agent skill folder `pob2` knows, relative to a home or workspace directory. */
export interface AgentSkillDir {
  /** Names the folder in backup paths, after its scope: `global-claude`, `workspace-agents`. */
  readonly id: string;
  readonly relSegments: readonly string[];
  /** Where `pob2 setup` deploys it, first to last; absent for a folder setup never creates. */
  readonly setupOrder?: number | undefined;
}

/**
 * Every agent skill folder `pob2` writes, in the order a refresh visits the home ones. `pob2
 * setup` deploys to the entries that have a `setupOrder`. A refresh updates only copies that
 * already exist: in the home, every entry; in a workspace, the setup ones.
 */
export const AGENT_SKILL_DIRS: readonly AgentSkillDir[] = [
  { id: "agents", relSegments: [".agents", "skills", "pob2"], setupOrder: 2 },
  { id: "claude", relSegments: [".claude", "skills", "pob2"], setupOrder: 0 },
  { id: "dsh", relSegments: [".dsh", "skills", "pob2"], setupOrder: 1 },
  { id: "pi", relSegments: [".pi", "agent", "skills", "pob2"] },
  { id: "codex", relSegments: [".codex", "skills", "pob2"] },
  { id: "gemini", relSegments: [".gemini", "antigravity", "skills", "pob2"] },
];

/** The folders `pob2 setup` deploys to, in its order; a workspace refresh visits the same. */
export const SETUP_SKILL_DIRS: readonly AgentSkillDir[] = AGENT_SKILL_DIRS.filter(
  (dir) => dir.setupOrder !== undefined,
).sort((a, b) => (a.setupOrder ?? 0) - (b.setupOrder ?? 0));

export function skillBackupFolderId(scope: "global" | "workspace", dir: AgentSkillDir): string {
  return `${scope}-${dir.id}`;
}
