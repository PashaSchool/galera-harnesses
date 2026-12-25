import fs from 'node:fs/promises';

import { mustRunFile, runFile } from './shell';

const git = (cwd: string, ...args: string[]) => mustRunFile('git', args, cwd);

/** The commit we branch from. Your uncommitted work is not part of it and agents cannot see it. */
export const headCommit = (cwd: string) => git(cwd, 'rev-parse', 'HEAD');

/**
 * A separate folder with the task branch. Your working copy is not changed, you can keep working in it.
 * -B: if the branch already exists from a previous run, it starts from base again.
 */
export async function addWorktree(repo: string, dir: string, branch: string, base: string): Promise<void> {
  await removeWorktree(repo, dir);
  await git(repo, 'worktree', 'add', '--quiet', '-B', branch, dir, base);
}

/** Removes the worktree folder with everything the agents left there. Safe to call even if it is already gone. */
export async function removeWorktree(repo: string, dir: string): Promise<void> {
  await runFile('git', ['worktree', 'remove', '--force', dir], repo);
  await fs.rm(dir, { recursive: true, force: true });
  await git(repo, 'worktree', 'prune');
}

/** Commits everything there is. Returns false if there is nothing to commit. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  await git(cwd, 'add', '-A');
  const staged = await git(cwd, 'status', '--porcelain');
  if (staged === '') return false;
  await git(cwd, 'commit', '-m', message);
  return true;
}

export const push = (cwd: string, branch: string) => git(cwd, 'push', '--set-upstream', 'origin', branch);

/** Files changed relative to the last commit, including new ones. */
export async function changedFiles(cwd: string): Promise<string[]> {
  const tracked = await git(cwd, 'diff', '--name-only', 'HEAD');
  const untracked = await git(cwd, 'ls-files', '--others', '--exclude-standard');

  return `${tracked}\n${untracked}`.split('\n').filter((line) => line !== '');
}

/** Temporarily hides the changes in these files, new files too. Returns a function that brings them back. */
export async function stashFiles(cwd: string, files: string[]): Promise<() => Promise<void>> {
  if (files.length === 0) return async () => {};
  await git(cwd, 'stash', 'push', '--include-untracked', '--quiet', '--', ...files);
  return async () => {
    await git(cwd, 'stash', 'pop', '--quiet');
  };
}
