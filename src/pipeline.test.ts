import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { AgentFailure } from './agent';
import { defaultConfig, useConfig, type Project } from './config';
import { recoverInterrupted, runTask, worktreeDir } from './pipeline';
import { STEPS, command, passed, type Step, type StepList } from './steps';
import { createMemoryStore } from './store/memory';
import type { Task } from './task';

// the tests must not depend on a local agent-loop.yaml
useConfig(defaultConfig());

// ---------- setup: real git, real worktrees, fake steps ----------

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

async function makeRepo(): Promise<string> {
  const cwd = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'shop-')));
  git(cwd, 'init', '--quiet', '--initial-branch=main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'test');
  await fs.writeFile(path.join(cwd, 'price.mjs'), 'export const price = () => 22;\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '--quiet', '-m', 'init');
  return cwd;
}

// env -u: inside `node --test` a nested `node --test` sees NODE_TEST_CONTEXT and always exits with code 0.
const project = (cwd: string): Project => ({ cwd, checkCommand: 'true', testCommand: 'env -u NODE_TEST_CONTEXT node --test', protectedPaths: [] });

let taskCounter = 0;
/** Each test takes its own id so that worktree folders do not collide. */
function makeTask(): Task {
  taskCounter++;
  return { id: `T-${process.pid}-${taskCounter}`, title: 'Test task', project: 'shop', description: '## Acceptance criteria\n\n- something\n' };
}

/** Fake team lead: writes a file into the worktree and remembers which feedback and attempt it was called with. */
function fakeLead(calls: Array<{ feedback: string; attempt: number }>, file = 'feature.txt'): Step {
  return async ({ project: proj, feedback, attempt }) => {
    calls.push({ feedback, attempt });
    await fs.writeFile(path.join(proj.cwd, file), `attempt ${attempt}\n`);
    return passed('files changed: 1', 0.1);
  };
}

/** Fake acceptance reviewer: returns the verdicts in order, then accepts. */
function fakeReviewer(rejections: string[]): Step {
  return async () => {
    const problem = rejections.shift();
    return problem === undefined ? passed('ok', 0.05) : { ok: false, note: 'no', feedback: problem, costUsd: 0.05 };
  };
}

// ---------- pipeline ----------

test('accepted: commit on the task branch, your working copy untouched, worktree removed', async () => {
  const cwd = await makeRepo();
  await fs.writeFile(path.join(cwd, 'mine.txt'), 'my uncommitted work\n');
  const task = makeTask();
  const store = createMemoryStore([task]);
  const calls: Array<{ feedback: string; attempt: number }> = [];
  let inspected = '';
  const steps: StepList = [['lead', fakeLead(calls)], ['check', command((p) => p.checkCommand)], ['reviewer', fakeReviewer([])]];

  await runTask(task, store, {
    projects: { shop: project(cwd) },
    steps,
    inspect: async (workdir) => {
      inspected = await fs.readFile(path.join(workdir, 'feature.txt'), 'utf8');
    },
  });

  assert.equal(store.statusOf(task), 'review');
  assert.equal(git(cwd, 'show', '--name-only', '--format=', `task/${task.id}`), 'feature.txt');
  assert.equal(inspected, 'attempt 1\n');
  assert.equal(await fs.readFile(path.join(cwd, 'mine.txt'), 'utf8'), 'my uncommitted work\n');
  assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  await assert.rejects(fs.access(worktreeDir(task)));
  assert.match(store.logsOf(task).join('\n'), /Spent: \$0\.15/);
});

test('second attempt: the team lead gets the remarks and the attempt number', async () => {
  const cwd = await makeRepo();
  const task = makeTask();
  const store = createMemoryStore([task]);
  const calls: Array<{ feedback: string; attempt: number }> = [];
  const steps: StepList = [['lead', fakeLead(calls)], ['reviewer', fakeReviewer(['yearly for Team must be 211.2'])]];

  await runTask(task, store, { projects: { shop: project(cwd) }, steps });

  assert.equal(store.statusOf(task), 'review');
  assert.deepEqual(calls, [
    { feedback: '', attempt: 1 },
    { feedback: 'yearly for Team must be 211.2', attempt: 2 },
  ]);
});

test('agent crash: no second attempt, failed, worktree removed', async () => {
  const cwd = await makeRepo();
  const task = makeTask();
  const store = createMemoryStore([task]);
  let leadCalls = 0;
  const brokenLead: Step = async () => {
    leadCalls++;
    throw new AgentFailure('team lead: agent stopped: error_max_turns');
  };

  await runTask(task, store, { projects: { shop: project(cwd) }, steps: [['lead', brokenLead]] });

  assert.equal(store.statusOf(task), 'failed');
  assert.equal(leadCalls, 1);
  assert.match(store.logsOf(task).join('\n'), /Crash:\*\* team lead: agent stopped: error_max_turns/);
  await assert.rejects(fs.access(worktreeDir(task)));
});

test('task without criteria: rejected for $0, no agents are called', async () => {
  const cwd = await makeRepo();
  const task = { ...makeTask(), description: 'Make it nice' };
  const store = createMemoryStore([task]);
  const calls: Array<{ feedback: string; attempt: number }> = [];

  await runTask(task, store, { projects: { shop: project(cwd) }, steps: [['lead', fakeLead(calls)]] });

  assert.equal(store.statusOf(task), 'failed');
  assert.equal(calls.length, 0);
  assert.match(store.logsOf(task)[0]!, /Not taking this task/);
});

test('recovery: an interrupted task becomes failed, worktree leftovers removed', async () => {
  const cwd = await makeRepo();
  const task = makeTask();
  git(cwd, 'worktree', 'add', '--quiet', '-b', `task/${task.id}`, worktreeDir(task));
  await fs.writeFile(path.join(worktreeDir(task), 'half-done.txt'), 'the agent did not finish\n');
  const store = createMemoryStore([task], 'in-progress');

  await recoverInterrupted(store, { shop: project(cwd) });

  assert.equal(store.statusOf(task), 'failed');
  await assert.rejects(fs.access(worktreeDir(task)));
  assert.equal(git(cwd, 'worktree', 'list').split('\n').length, 1);
});

// ---------- the tests-bite step on real tests ----------

const testsBite = STEPS.find(([name]) => name === 'tests-bite')![1];

/** A working copy where the "developer" changed price.mjs and the "test writer" wrote price.test.mjs with the given body. */
async function repoWithChange(testBody: string): Promise<string> {
  const cwd = await makeRepo();
  await fs.writeFile(path.join(cwd, 'price.mjs'), 'export const price = () => 22;\nexport const yearly = () => 211.2;\n');
  const testFile = `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport * as m from './price.mjs';\n\n${testBody}\n`;
  await fs.writeFile(path.join(cwd, 'price.test.mjs'), testFile);
  return cwd;
}

test('tests-bite: a test for the new function fails on the old code, the step passes', async () => {
  const cwd = await repoWithChange("test('yearly', () => assert.equal(m.yearly(), 211.2));");

  const outcome = await testsBite({ task: makeTask(), project: project(cwd), feedback: '', attempt: 1 });

  assert.equal(outcome.ok, true);
  assert.match(await fs.readFile(path.join(cwd, 'price.mjs'), 'utf8'), /yearly/, 'code changes are back in place');
});

test('tests-bite: a test that is green even without the changes fails the step', async () => {
  const cwd = await repoWithChange("test('price', () => assert.equal(m.price(), 22));");

  const outcome = await testsBite({ task: makeTask(), project: project(cwd), feedback: '', attempt: 1 });

  assert.equal(outcome.ok, false);
  assert.match(outcome.note, /green even without the code changes/);
  assert.match(await fs.readFile(path.join(cwd, 'price.mjs'), 'utf8'), /yearly/);
});
