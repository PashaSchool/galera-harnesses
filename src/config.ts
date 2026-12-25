import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parse } from 'yaml';
import { z } from 'zod';

/**
 * A path inside the repository, stored without "./" and without a trailing slash.
 * An entry that could never match a file is an error: a silent miss would leave the file unprotected.
 */
const ProtectedPathSchema = z
  .string()
  .transform((entry) => path.posix.normalize(entry.trim()).replace(/\/+$/, ''))
  .refine(
    (entry) => entry !== '' && entry !== '.' && !entry.startsWith('/') && entry.split('/')[0] !== '..' && !/[*?[\]{}]/.test(entry),
    'must be a path inside the repository, without "..", wildcards or a leading "/"',
  );

const ProjectSchema = z.strictObject({
  /** Repository folder. Agents do not work in it but in a separate worktree next to it. */
  cwd: z.string(),
  /** Quick "does the code build at all" check: types, lint. Run by code, not by an agent. */
  checkCommand: z.string(),
  /** Runs the unit tests. Also run by code. */
  testCommand: z.string(),
  /** What to do in a fresh worktree before the agents start, e.g. "npm ci". */
  setupCommand: z.string().optional(),
  /** Files that control the build and the checks. Developers must not edit them. An entry covers the file and everything under it. */
  protectedPaths: z.array(ProtectedPathSchema),
  /** owner/name on GitHub. If set, tasks come from issues and the result becomes a pull request. */
  repo: z.string().optional(),
});

const ModelsSchema = z.strictObject({
  lead: z.string().default('claude-sonnet-5-5'),
  developer: z.string().default('claude-sonnet-5-5'),
  testWriter: z.string().default('claude-sonnet-5-5'),
  reviewer: z.string().default('claude-sonnet-5-5'),
  prReviewer: z.string().default('claude-sonnet-5-5'),
  /** Used by the lead and the developers on the second attempt. */
  escalation: z.string().default('claude-opus-5-5'),
});

const PathsSchema = z.strictObject({
  tasksDir: z.string().default('./tasks'),
  /** Default: Board.md next to the tasks folder. */
  boardFile: z.string().optional(),
  eventsFile: z.string().default('./.agent-loop/events.jsonl'),
  runsDir: z.string().default('./.agent-loop/runs'),
  /** Default: agent-loop-worktrees in the system temp folder. */
  worktreesDir: z.string().optional(),
});

const ConfigSchema = z.strictObject({
  taskSource: z.enum(['files', 'github']).default('files'),
  maxAttempts: z.number().int().positive().default(2),
  pollIntervalMs: z.number().int().positive().default(5_000),
  /** Budget and turn limit of one agent call, not of a whole task. */
  budgetUsdPerRun: z.number().positive().default(3),
  maxTurnsPerRun: z.number().int().positive().default(60),
  models: ModelsSchema.prefault({}),
  paths: PathsSchema.prefault({}),
  projects: z.record(z.string(), ProjectSchema),
});

export type Project = z.infer<typeof ProjectSchema>;

export interface Config extends Omit<z.infer<typeof ConfigSchema>, 'paths'> {
  /** All absolute. */
  paths: { tasksDir: string; boardFile: string; eventsFile: string; runsDir: string; worktreesDir: string };
}

type Env = Record<string, string | undefined>;

const DEFAULT_FILE = 'agent-loop.yaml';
const EXAMPLE_FILE = 'agent-loop.example.yaml';

function validate(raw: unknown, source: string) {
  const result = ConfigSchema.safeParse(raw);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const where = issue.path.join('.');
    return `  ${where ? `${where}: ` : ''}${issue.message}`;
  });
  throw new Error(`invalid config ${source}:\n${problems.join('\n')}`);
}

/**
 * Order of precedence: defaults, then the file, then environment variables.
 * Paths from the file are relative to the file, paths from the environment to the current folder.
 */
function build(raw: Record<string, unknown>, baseDir: string, env: Env, source: string): Config {
  const config = validate({ ...raw, ...(env.TASK_SOURCE ? { taskSource: env.TASK_SOURCE } : {}) }, source);
  const fromFile = (value: string) => path.resolve(baseDir, value);

  const tasksDir = env.TASKS_DIR ? path.resolve(env.TASKS_DIR) : fromFile(config.paths.tasksDir);

  let boardFile = path.join(tasksDir, '..', 'Board.md');
  if (config.paths.boardFile) boardFile = fromFile(config.paths.boardFile);
  if (env.BOARD_FILE) boardFile = path.resolve(env.BOARD_FILE);

  let worktreesDir = path.join(os.tmpdir(), 'agent-loop-worktrees');
  if (config.paths.worktreesDir) worktreesDir = fromFile(config.paths.worktreesDir);
  if (env.WORKTREES_DIR) worktreesDir = path.resolve(env.WORKTREES_DIR);
  // git reports real paths, so a symlinked temp folder would not match its own worktrees
  fs.mkdirSync(worktreesDir, { recursive: true });
  worktreesDir = fs.realpathSync(worktreesDir);

  const projects: Record<string, Project> = {};
  for (const [name, project] of Object.entries(config.projects)) {
    projects[name] = { ...project, cwd: fromFile(project.cwd) };
  }

  return {
    ...config,
    projects,
    paths: {
      tasksDir,
      boardFile,
      eventsFile: env.EVENTS_FILE ? path.resolve(env.EVENTS_FILE) : fromFile(config.paths.eventsFile),
      runsDir: env.RUNS_DIR ? path.resolve(env.RUNS_DIR) : fromFile(config.paths.runsDir),
      worktreesDir,
    },
  };
}

export function loadConfig(file?: string, env: Env = process.env): Config {
  const absolute = path.resolve(file ?? env.AGENT_LOOP_CONFIG ?? DEFAULT_FILE);

  let text: string;
  try {
    text = fs.readFileSync(absolute, 'utf8');
  } catch {
    throw new Error(`config file not found: ${absolute}. Copy ${EXAMPLE_FILE} to ${DEFAULT_FILE} and fill it in.`);
  }

  const raw: unknown = parse(text) ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`invalid config ${absolute}: expected a mapping at the top level`);

  return build(raw as Record<string, unknown>, path.dirname(absolute), env, absolute);
}

/** Defaults only, no file and no environment. For tests. */
export function defaultConfig(): Config {
  return build({ projects: {} }, process.cwd(), {}, '(defaults)');
}

let current: Config | undefined;

/** The config of this process. Read from disk on first use, so importing a module never touches the file. */
export function config(): Config {
  current ??= loadConfig();
  return current;
}

/** Replaces the config of this process. For tests. */
export function useConfig(next: Config): void {
  current = next;
}
