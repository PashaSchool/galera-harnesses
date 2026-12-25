import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { loadConfig } from './config';

function write(yaml: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-loop-config-')));
  const file = path.join(dir, 'agent-loop.yaml');
  fs.writeFileSync(file, yaml);
  return file;
}

const MINIMAL = `
projects:
  shop:
    cwd: ../demo-shop
    checkCommand: npm run check
    testCommand: npm test
    protectedPaths: [package.json, scripts/]
`;

test('a file with only projects gets every default filled in', () => {
  const config = loadConfig(write(MINIMAL), {});

  assert.equal(config.taskSource, 'files');
  assert.equal(config.maxAttempts, 2);
  assert.equal(config.budgetUsdPerRun, 3);
  assert.equal(config.maxTurnsPerRun, 60);
  assert.equal(config.pollIntervalMs, 5000);
  assert.equal(config.models.lead, 'claude-sonnet-5-5');
  assert.equal(config.models.escalation, 'claude-opus-5-5');
  assert.deepEqual(config.projects.shop!.protectedPaths, ['package.json', 'scripts']);
});

test('paths are resolved relative to the config file, not to the current folder', () => {
  const file = write(`${MINIMAL}\npaths:\n  tasksDir: ./my-tasks\n`);
  const dir = path.dirname(file);
  const config = loadConfig(file, {});

  assert.equal(config.projects.shop!.cwd, path.resolve(dir, '../demo-shop'));
  assert.equal(config.paths.tasksDir, path.join(dir, 'my-tasks'));
  assert.equal(config.paths.boardFile, path.join(dir, 'Board.md'));
  assert.equal(config.paths.eventsFile, path.join(dir, '.agent-loop/events.jsonl'));
});

test('values from the file replace the defaults', () => {
  const config = loadConfig(write(`${MINIMAL}\nmaxAttempts: 3\nmodels:\n  lead: some-model\n`), {});

  assert.equal(config.maxAttempts, 3);
  assert.equal(config.models.lead, 'some-model');
  assert.equal(config.models.developer, 'claude-sonnet-5-5');
});

test('environment variables win over the file', () => {
  const file = write(`${MINIMAL}\ntaskSource: files\n`);
  const config = loadConfig(file, { TASK_SOURCE: 'github', TASKS_DIR: '/tmp/elsewhere' });

  assert.equal(config.taskSource, 'github');
  assert.equal(config.paths.tasksDir, '/tmp/elsewhere');
});

test('an unknown key is an error that names the key', () => {
  assert.throws(() => loadConfig(write(`${MINIMAL}\nmaxAttemps: 3\n`), {}), /maxAttemps/);
});

test('a missing required field is an error that names the field', () => {
  const file = write('projects:\n  shop:\n    cwd: ../demo-shop\n    checkCommand: x\n    protectedPaths: []\n');

  assert.throws(() => loadConfig(file, {}), /projects\.shop\.testCommand/);
});

test('an unknown task source is rejected', () => {
  assert.throws(() => loadConfig(write(MINIMAL), { TASK_SOURCE: 'jira' }), /taskSource/);
});

test('a missing file says how to create one', () => {
  assert.throws(() => loadConfig('/nonexistent/agent-loop.yaml', {}), /agent-loop\.example\.yaml/);
});

const withPaths = (paths: string) => MINIMAL.replace('[package.json, scripts/]', paths);

test('protected paths are normalized, so "./x" and "x//" still protect x', () => {
  const config = loadConfig(write(withPaths('[./package.json, scripts//, ./.github/]')), {});

  assert.deepEqual(config.projects.shop!.protectedPaths, ['package.json', 'scripts', '.github']);
});

test('a protected path that could never match is rejected', () => {
  for (const bad of ['""', '/etc/passwd', '../outside', 'src/*.ts', '.']) {
    assert.throws(() => loadConfig(write(withPaths(`[${bad}]`)), {}), /protectedPaths/, bad);
  }
});
