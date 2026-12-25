import path from 'node:path';

import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__|__snapshots__)\//;
const EDIT_TOOLS = 'Edit|Write|NotebookEdit';

export const isTestFile = (file: string) => TEST_FILE.test(file);

export interface EditRule {
  /** true if this file must not be touched. The path is relative to the repository root. */
  isForbidden: (file: string) => boolean;
  /** What to tell the agent when it is stopped. */
  reason: string;
}

/** Always the first rule: everything outside the repository folder. If the path cannot be resolved it lands here too: an extra denial is better than an extra permission. */
const OUTSIDE_REPO: EditRule = {
  isForbidden: (file) => file.startsWith('..') || path.isAbsolute(file),
  reason: 'Only files inside the repository may be edited',
};

/** Files that control the build and the checks. Whoever edits them can rewrite the rules of the game. */
export function protectedFilesRule(protectedPaths: string[]): EditRule {
  return {
    // an entry is both a file and a folder: "scripts" and "scripts/" protect the same things
    isForbidden: (file) =>
      protectedPaths.some((entry) => {
        const bare = entry.replace(/\/+$/, '');
        return file === bare || file.startsWith(`${bare}/`);
      }),
    reason: 'This file controls the build and the checks, agents must not change it. If there is no way around it, say so in your report',
  };
}

/**
 * A safeguard in code, not in the prompt: before every file edit the SDK asks us,
 * and we answer "no" if the path breaks at least one rule. Applies to subagents too.
 */
export function denyEdits(cwd: string, ...rules: EditRule[]): NonNullable<Options['hooks']> {
  const guard: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const toolInput = input.tool_input as { file_path?: string; notebook_path?: string };
    const target = toolInput.file_path ?? toolInput.notebook_path;
    if (target === undefined) return {};
    const file = path.relative(cwd, path.resolve(cwd, target));
    const broken = [OUTSIDE_REPO, ...rules].find((rule) => rule.isForbidden(file));
    if (!broken) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `${broken.reason} (file: ${file})`,
      },
    };
  };

  return { PreToolUse: [{ matcher: EDIT_TOOLS, hooks: [guard] }] };
}
