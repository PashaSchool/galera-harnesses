import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path';


export interface Project {
  /** Repository folder. Agents do not work in it but in a separate worktree next to it. */
  cwd: string;
  /** Quick "does the code build at all" check: types, lint. Run by code, not by an agent. */
  checkCommand: string;
  /** Runs the unit tests. Also run by code. */
  testCommand: string;
  /** What to do in a fresh worktree before the agents start, e.g. "npm ci". Not needed for demo-shop. */
  setupCommand?: string;
  /** Files that control the build and the checks. Developers must not edit them. A folder ends with "/". */
  protectedPaths: string[];
  /** owner/name on GitHub. If set, tasks come from issues and the result becomes a pull request. */
  repo?: string;
}

export const PROJECTS: Record<string, Project> = {
  shop: {
    cwd: path.resolve('../demo-shop'),
    checkCommand: 'npm run check',
    testCommand: 'npm test',
    protectedPaths: ['package.json', 'package-lock.json', 'scripts/', 'CLAUDE.md', '.claude/', '.github/'],
    repo: process.env.SHOP_REPO,
  },
};

export const TASK_SOURCE = process.env.TASK_SOURCE ?? 'files';
export const TASKS_DIR = path.resolve(process.env.TASKS_DIR ?? './tasks');
export const BOARD_FILE = path.resolve(process.env.BOARD_FILE ?? path.join(TASKS_DIR, '..', 'Board.md'));
export const EVENTS_FILE = path.resolve(process.env.EVENTS_FILE ?? './.agent-loop/events.jsonl');
export const RUNS_DIR = path.resolve(process.env.RUNS_DIR ?? './.agent-loop/runs');

const worktreesDir = path.resolve(process.env.WORKTREES_DIR ?? path.join(os.tmpdir(), 'agent-loop-worktrees'));
fs.mkdirSync(worktreesDir, { recursive: true });
export const WORKTREES_DIR = fs.realpathSync(worktreesDir);

export const MAX_ATTEMPTS = 2;
export const POLL_INTERVAL_MS = 5_000;
export const MODELS = {
  lead: 'claude-sonnet-5-5',
  developer: 'claude-sonnet-5-5',
  testWriter: 'claude-sonnet-5-5',
  reviewer: 'claude-sonnet-5-5',
  prReviewer: 'claude-sonnet-5-5',
};


export const ESCALATION_MODEL = 'claude-opus-5-5';
export const MAX_BUDGET_USD_PER_RUN = 3;
export const MAX_TURNS_PER_RUN = 60;
