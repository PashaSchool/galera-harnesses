import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AgentFailure } from './agent';
import type { Project } from './config';
import type { StepName } from './events';
import { changedFiles, stashFiles } from './git';
import { isTestFile } from './guards';
import { runLead } from './roles/lead';
import { runReviewer } from './roles/reviewer';
import { runTestWriter } from './roles/test-writer';
import { run } from './shell';
import type { Task } from './task';
import { Agent } from 'node:https';

export interface StepInput {
  task: Task;
  project: Project;
  feedback: string;
  attempt: number;
}

export interface StepOutcome {
  ok: boolean;
  note: string;
  feedback: string;
  costUsd: number;
}

export type Step = (input: StepInput) => Promise<StepOutcome>;
export type StepList = ReadonlyArray<readonly [StepName, Step]>;

export const passed = (note: string, costUsd = 0): StepOutcome => ({ ok: true, note, feedback: '', costUsd });

const lead: Step = async ({ task, project, feedback, attempt }) => {
  const result = await runLead(task, project, feedback, attempt)

  if (!result.ok) throw new AgentFailure(`Teamlead: ${result.text}`);

  const files = await changedFiles(project.cwd);

  if (files.length === 0) {
    const note = 'developer change NOTHING'

    return { ok: false, note, feedback: `{note}. Teamlead report ${result.text}`, costUsd: result.costUsd };
  }

  return passed(`files changed: ${files.length}`,  result.costUsd)
}

export const command = (pick: (project: Project) => string): Step => async ({ project }) => {
  const commandLine = pick(project);
  const result = await run(commandLine, project.cwd);

  if (result.ok) return passed(`\`${commandLine}\` ok`);

  return { ok: false, note: `\`${commandLine}\` failed`, feedback: `Command ${commandLine} failed:\n${result.output}`, costUsd: 0 };
};

async function codeFingerprint(cwd: string): Promise<string> {
  const files = (await changedFiles(cwd)).filter((file) => !isTestFile(file)).sort();
  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(file);
    hash.update(await fs.readFile(path.join(cwd, file)).catch(() => Buffer.from('deleted')));
  }

  return hash.digest('hex');
}

const testWriter: Step = async ({ task, project, feedback }) => {
  const codeBefore = await codeFingerprint(project.cwd);
  const { report, costUsd } = await runTestWriter(task, project, feedback);

  if ((await codeFingerprint(project.cwd)) !== codeBefore) {
    throw new AgentFailure('code changed while the test writer was working: the lock was bypassed, a human is needed');
  }

  const written = (await changedFiles(project.cwd)).filter(isTestFile);

  if (written.length === 0) {
    return { ok: false, note: 'no tests written', feedback: `The test writer did not write a single test: ${report.summary}`, costUsd };
  }

  if (report.bugs.length > 0) {
    const bugs = `Tests found bugs in the code:\n${report.bugs.join('\n')}`;

    return { ok: false, note: `bugs found: ${report.bugs.length}`, feedback: bugs, costUsd };
  }

  return passed(`${written.join(', ')}. ${report.summary}`, costUsd);
};


const testsBite: Step = async ({ project }) => {
  const codeFiles = (await changedFiles(project.cwd)).filter((file) => !isTestFile(file));
  const restore = await stashFiles(project.cwd, codeFiles);

  let withoutChanges;
  try {
    withoutChanges = await run(project.testCommand, project.cwd);
  } finally {
    await restore();
  }

  if (!withoutChanges.ok) return passed('tests are red without the code changes, so they do check something');

  const note = 'tests are green even without the code changes';

  return { ok: false, note, feedback: `${note}: they do not check the new behaviour. Tests must fail on the old code.`, costUsd: 0 };
};

const reviewer: Step = async ({ task, project }) => {
  const { verdict, costUsd } = await runReviewer(task, project);

  if (verdict.passed) return passed(verdict.summary, costUsd);

  return { ok: false, note: verdict.summary, feedback: verdict.problems.join('\n'), costUsd };
};

export const STEPS: StepList = [
  ['lead', lead],
  ['check', command((project) => project.checkCommand)],
  ['test-writer', testWriter],
  ['tests-bite', testsBite],
  ['tests', command((project) => project.testCommand)],
  ['reviewer', reviewer],
];
