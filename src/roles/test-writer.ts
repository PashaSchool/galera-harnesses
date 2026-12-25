import { z } from 'zod'

import { AgentFailure, runAgent } from '../agent'
import { config, type Project } from '../config'
import { denyEdits, isTestFile } from '../guards'
import { toJsonSchema } from '../schema'
import { taskBrief, type Task } from '../task'

const RULES = `
You are the unit test writer. Someone else wrote the code.
1. Look at the changes with "git diff" and "git status", read the changed files and the existing tests next to them.
2. Write unit tests for the new behaviour: one test per acceptance criterion that can be checked by code, plus edge cases (empty, zero, negative, wrong type).
3. Take expected values from the task, not from the code. If the task says 211.2, the test expects 211.2 even when the code returns something else.
4. Run the tests with the command from the assignment.

You may create and edit ONLY test files (*.test.*, *.spec.*, __tests__/). An edit to any other file will be blocked.
Tests must not change project files: the pipeline checks this after you.
If a test fails because of a bug in the code, do NOT adjust the test. Leave it red and describe the bug in bugs.
In the terminal only "git diff", "git status", "npm test" and "npm run <script>" are allowed. Run each command separately, without "&&" or pipes.`


export const TestReport = z.object({
  testFiles: z.array(z.string()).describe('paths to the test files you created or changed'),
  summary: z.string().describe('one or two sentences: what the tests cover'),
  bugs: z.array(z.string()).describe('bugs in the code that the tests revealed; an empty list if everything is green')
})

export type TestReport = z.infer<typeof TestReport>;

export interface TestWriterResult {
  report: TestReport;
  costUsd: number;
}

export async function runTestWriter(task: Task, project: Project, feedback: string): Promise<TestWriterResult> {
  const retryNote = feedback === '' ? '' : `\n\nRemarks from the previous attempt (they may concern both code and tests):\n${feedback}`

  const result = await runAgent({
    taskId: task.id,
    label: 'test-writer',
    prompt: `Write unit tests for this task. Command to run the tests: ${project.testCommand}\n\n${taskBrief(task)}${retryNote}`,
    options: {
      cwd: project.cwd,
      model: config().models.testWriter,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: RULES },
      permissionMode: 'acceptEdits',
      allowedTools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(git diff:*)', 'Bash(git status:*)', 'Bash(npm run:*)', 'Bash(npm test:*)'],
      hooks: denyEdits(project.cwd, { isForbidden: (file) => !isTestFile(file), reason: 'The test writer edits only test files' }),
      outputFormat: { type: "json_schema", schema: toJsonSchema(TestReport) }
    }
  });

  if (!result.ok) throw new AgentFailure(`test writer: ${result.text}`);

  const report = TestReport.safeParse(result.structured);

  if(report.success) {
    return {
      report: report.data, costUsd: result.costUsd
    }
  }

  return {
    report: {testFiles: [], summary: 'test writer returned no report', bugs: [result.text] },
    costUsd: result.costUsd
  }
}
