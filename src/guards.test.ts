import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Options, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';

import { denyEdits, isTestFile, protectedFilesRule } from './guards';

const CWD = '/repo';

/** Ask the hook the way the SDK asks it before a file edit. Returns 'allow' or the denial reason. */
async function decide(hooks: NonNullable<Options['hooks']>, filePath: string): Promise<string> {
  const hook = hooks.PreToolUse![0]!.hooks[0]!;
  const input: PreToolUseHookInput = {
    session_id: 'test',
    transcript_path: '',
    cwd: CWD,
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: filePath },
    tool_use_id: 'call-1',
  };
  const output = await hook(input, 'call-1', { signal: new AbortController().signal });
  if ('hookSpecificOutput' in output && output.hookSpecificOutput?.hookEventName === 'PreToolUse') {
    return output.hookSpecificOutput.permissionDecisionReason ?? 'deny';
  }
  return 'allow';
}

const developerHooks = denyEdits(
  CWD,
  { isForbidden: isTestFile, reason: 'tests' },
  protectedFilesRule(['package.json', 'scripts/']),
);

test('a developer may edit code', async () => {
  assert.equal(await decide(developerHooks, '/repo/server/pricing.mjs'), 'allow');
  assert.equal(await decide(developerHooks, 'web/pricing-card.mjs'), 'allow');
});

test('a developer may not edit tests', async () => {
  assert.match(await decide(developerHooks, '/repo/server/pricing.test.mjs'), /^tests/);
  assert.match(await decide(developerHooks, 'web/__snapshots__/card.snap'), /^tests/);
});

test('a developer may not edit build files', async () => {
  assert.match(await decide(developerHooks, '/repo/package.json'), /controls the build/);
  assert.match(await decide(developerHooks, '/repo/scripts/check.mjs'), /controls the build/);
  assert.equal(await decide(developerHooks, '/repo/server/package.json.md'), 'allow');
});

test('nobody may edit outside the repository', async () => {
  assert.match(await decide(developerHooks, '/etc/hosts'), /inside the repository/);
  assert.match(await decide(developerHooks, '/repo/../other/file.mjs'), /inside the repository/);
});

test('the test writer may edit only tests', async () => {
  const testWriterHooks = denyEdits(CWD, { isForbidden: (file) => !isTestFile(file), reason: 'tests only' });
  assert.equal(await decide(testWriterHooks, '/repo/server/pricing.test.mjs'), 'allow');
  assert.match(await decide(testWriterHooks, '/repo/server/pricing.mjs'), /^tests only/);
});

test('a protected entry covers both the file and everything under it, with or without a trailing slash', () => {
  const rule = protectedFilesRule(['scripts', '.github/', 'package.json']);

  assert.equal(rule.isForbidden('scripts/check.mjs'), true);
  assert.equal(rule.isForbidden('scripts'), true);
  assert.equal(rule.isForbidden('.github/workflows/ci.yml'), true);
  assert.equal(rule.isForbidden('package.json'), true);
  assert.equal(rule.isForbidden('scripts-extra/x.mjs'), false);
  assert.equal(rule.isForbidden('package.json.bak'), false);
});
