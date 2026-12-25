import path from 'node:path';

import { config, type Project } from './config';
import { emit } from './events';
import { addWorktree, commitAll, headCommit, push, removeWorktree } from './git';
import { openPullRequest, commentReview } from './github';
import { formatPrReview, runPrReviewer } from './roles/pr-reviwer'
import { run as runCommand } from './shell';
import { STEPS, type StepList } from './steps';
import { findTaskProblem, type Task, type TaskStore } from './task';

export interface PipelineDeps {
  projects: Record<string, Project>;
  steps: StepList;
  inspect?: (workdir: string) => Promise<void>;
}

const realDeps = (): PipelineDeps => ({ projects: config().projects, steps: STEPS });

interface Run {
  task: Task;
  project: Project;
  base: string;
  costUsd: number;
  journal: string[];
}

type Outcome = 'review' | 'failed';

export const worktreeDir = (task: Task) => path.join(config().paths.worktreesDir, `${task.project}-${task.id}`);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function attempt(run: Run, steps: StepList, feedback: string, attemptNumber: number): Promise<string> {
  const { task, project } = run;

  for (const [name, step] of steps) {
    emit({ type: 'step.started', taskId: task.id, step: name });

    const outcome = await step({ task, project, feedback, attempt: attemptNumber });

    run.costUsd += outcome.costUsd;
    run.journal.push(`- ${outcome.ok ? '✅' : '❌'} **${name}**: ${outcome.note}`);

    emit({ type: 'step.finished', taskId: task.id, step: name, ok: outcome.ok, costUsd: outcome.costUsd, note: outcome.note });

    if (!outcome.ok) return outcome.feedback;
  }

  return '';
}

async function attemptUntilAccepted(run: Run, steps: StepList): Promise<string> {
  let feedback = '';
  for (let attemptNumber = 1; attemptNumber <= config().maxAttempts; attemptNumber++) {
    emit({ type: 'attempt.started', taskId: run.task.id, attempt: attemptNumber });

    run.journal.push(`\n**Attempt ${attemptNumber}**`);
    feedback = await attempt(run, steps, feedback, attemptNumber);

    if (feedback === '') return '';
  }
  return feedback;
}

async function reviewPullRequest(run: Run, url: string): Promise<string> {
  try {
    const { review, costUsd } = await runPrReviewer(run.task, run.project, run.base);
    run.costUsd += costUsd;
    await commentReview(url, formatPrReview(review));
    return `Agent review: ${review.remarks.length} remarks ($${costUsd.toFixed(2)}).`;
  } catch (error) {
    return `Agent review failed: ${message(error)}`;
  }
}


async function deliver(run: Run, branch: string): Promise<string> {
  const { task, project } = run;

  await commitAll(project.cwd, `feat: ${task.title} (#${task.id})`);

  if (!project.repo) return `Branch \`${branch}\` is ready for review.`;

  await push(project.cwd, branch);

  const body = `Closes #${task.id}\n\n${run.journal.join('\n')}`;

  const url = await openPullRequest(project.repo, { branch, title: task.title, body });

  return `Pull request: ${await reviewPullRequest(run, url)}`;
}

async function work(run: Run, store: TaskStore, deps: PipelineDeps): Promise<Outcome> {
  const { task } = run;
  const repo = run.project.cwd;
  const branch = `task/${task.id}`;
  const workdir = worktreeDir(task);
  run.base = await headCommit(repo);
  await addWorktree(repo, workdir, branch, run.base);
  // From this line on, all steps and agents work in the worktree. Your working copy is not changed.
  run.project = { ...run.project, cwd: workdir };
  try {
    await store.setStatus(task, 'in-progress');
    if (run.project.setupCommand) {
      const setup = await runCommand(run.project.setupCommand, workdir);
      if (!setup.ok) throw new Error(`setupCommand failed:\n${setup.output}`);
    }
    const feedback = await attemptUntilAccepted(run, deps.steps);
    if (feedback === '') {
      run.journal.push(`\n${await deliver(run, branch)}`);
      await store.setStatus(task, 'review');
      return 'review';
    }
    run.journal.push(`\n**Not accepted.** Latest remarks:\n${feedback}`);
    await store.setStatus(task, 'failed');
    return 'failed';
  } finally {
    try {
      await deps.inspect?.(workdir);
    } finally {
      await removeWorktree(repo, workdir);
    }
  }
}


export async function runTask(task: Task, store: TaskStore, deps: PipelineDeps = realDeps()): Promise<void> {
  emit({ type: 'task.started', taskId: task.id, title: task.title });

  const project = deps.projects[task.project];
  const problem = project ? findTaskProblem(task) : `unknown project "${task.project}"`;

  if (!project || problem) {
    await store.log(task, `Not taking this task: ${problem}`);
    await store.setStatus(task, 'failed');

    return emit({ type: 'task.finished', taskId: task.id, status: 'failed', costUsd: 0 });
  }

  const run: Run = { task, project, base: '', costUsd: 0, journal: [] };
  let status: Outcome = 'failed';

  try {
    status = await work(run, store, deps);
  } catch (error) {
    run.journal.push(`\n**Crash:** ${message(error)}`);
    await store.setStatus(task, 'failed');
  }
  await store.log(task, `${run.journal.join('\n').trim()}\n\nSpent: $${run.costUsd.toFixed(2)}`);
  emit({ type: 'task.finished', taskId: task.id, status, costUsd: run.costUsd });
}

export async function recoverInterrupted(store: TaskStore, projects: Record<string, Project> = config().projects): Promise<void> {
  for (const task of await store.listInProgress()) {
    const project = projects[task.project];

    if (project) await removeWorktree(project.cwd, worktreeDir(task));

    await store.log(task, '**Crash:** the pipeline was stopped mid-run. The draft made by the agents was discarded.');
    await store.setStatus(task, 'failed');
  }
}
