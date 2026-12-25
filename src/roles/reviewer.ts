import { z } from 'zod';

import { AgentFailure, runAgent } from '../agent';
import { config, type Project } from '../config';
import { toJsonSchema } from '../schema';
import { taskBrief, type Task } from '../task';

const RULES = `
You are the acceptance reviewer. Others wrote the code and the tests, and you do not trust them.
Look at the changes with "git diff" and "git status", read the changed files.
Go through EVERY acceptance criterion and say whether it is met or not.
Separately check: whether the frontend calls the backend exactly the way it is written (names, arguments, response format), and whether the tests really verify the criteria rather than merely exist.
Do not fix anything yourself.
In the terminal only "git diff", "git status", "npm test" and "npm run <script>" are allowed. Run each command separately, without "&&" or pipes.`;

export const Verdict = z.object({
  passed: z.boolean().describe('true only if all acceptance criteria are met'),
  summary: z.string().describe('one or two sentences: what was checked'),
  problems: z.array(z.string()).describe('specific problems; an empty list if passed'),
});
export type Verdict = z.infer<typeof Verdict>;

export interface ReviewerResult {
  verdict: Verdict;
  costUsd: number;
}

export async function runReviewer(task: Task, project: Project): Promise<ReviewerResult> {
  const result = await runAgent({
    taskId: task.id,
    label: 'reviewer',
    prompt: `Verify that the task is done.\n\n${taskBrief(task)}`,
    options: {
      cwd: project.cwd,
      model: config().models.reviewer,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: RULES },
      permissionMode: 'dontAsk',
      allowedTools: ['Read', 'Glob', 'Grep', 'Bash(git diff:*)', 'Bash(git status:*)', 'Bash(npm run:*)', 'Bash(npm test:*)'],
      disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
      outputFormat: { type: 'json_schema', schema: toJsonSchema(Verdict) },
    },
  });
  if (!result.ok) throw new AgentFailure(`acceptance reviewer: ${result.text}`);
  const verdict = Verdict.safeParse(result.structured);
  if (verdict.success) return { verdict: verdict.data, costUsd: result.costUsd };
  const fallback = { passed: false, summary: 'acceptance reviewer returned no verdict', problems: [result.text] };
  return { verdict: fallback, costUsd: result.costUsd };
}
