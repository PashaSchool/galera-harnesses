import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';

import { runAgent, type AgentResult } from '../agent';
import { config, type Project } from '../config';
import { denyEdits, isTestFile, protectedFilesRule } from '../guards';
import { taskBrief, type Task } from '../task';

const DEVELOPER_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'];
const DEVELOPER_RULES = `
Do exactly what the team lead's assignment says, nothing more.
Do not write or touch unit tests: a separate person writes them.
Do not touch package.json, lock files, scripts/, CLAUDE.md, .claude/ or .github/: edits there are blocked. If there is no way around it, say in your report what exactly and why.
Do not run git commit and do not switch branches.
In the terminal only "npm run <script>" and "npx tsc" are allowed. Run each command separately, without "&&" or pipes.
At the end list the changed files and the exact names and signatures of everything you exposed.`;

/** Subagents. The team lead sees only the description and decides whom to call. */
function developers(model: string): Record<string, AgentDefinition> {
  return {
    backend: {
      description: 'Backend developer: API, data, business logic, server code.',
      prompt: `You are a backend developer. Validate input at the boundary, follow the existing project patterns.${DEVELOPER_RULES}`,
      tools: DEVELOPER_TOOLS,
      model,
    },
    frontend: {
      description: 'Frontend developer: pages, components, styles, everything the user sees.',
      prompt: `You are a frontend developer. Stick to the existing components and styles, do not add dependencies.${DEVELOPER_RULES}`,
      tools: DEVELOPER_TOOLS,
      model,
    },
  };
}

const LEAD_PROMPT = `You are a full-stack team lead. You do not write code yourself: you have no editing tools.
You have two developers: backend and frontend. They do NOT see the task and do not see each other. Write everything they need to know into the assignment.

How to work:
1. Read the task and the project files you need.
2. Decide who is needed: only backend, only frontend, or both.
3. If both, first write down the contract between them: function or endpoint names, arguments, return values, example values.
4. Call backend with run_in_background: false and wait for its report. Then call frontend and pass it what backend actually did, not what you planned.
5. Re-read the changed files. If the parts do not fit together, send the right developer back to rework.

Do not call a developer if there is no work for them.
At the end write: whom you called, what the contract was, which files were changed.`;

export function runLead(task: Task, project: Project, feedback: string, attempt: number): Promise<AgentResult> {
  const retryNote = feedback === '' ? '' : `\n\nThe previous attempt did not pass the checks. Fix the code, not the tests:\n${feedback}`;
  // The first attempt runs on the regular model. If it fails, the second one gets a stronger model.
  const isEscalated = attempt > 1;
  const lead: AgentDefinition = {
    description: 'Full-stack team lead: plans and hands out work, does not write code.',
    tools: ['Read', 'Glob', 'Grep', 'Agent'],
    model: isEscalated ? config().models.escalation : config().models.lead,
    prompt: LEAD_PROMPT,
  };

  return runAgent({
    taskId: task.id,
    label: 'lead',
    prompt: `${taskBrief(task)}${retryNote}`,
    options: {
      sandbox: {enabled: true, allowUnsandboxedCommands: false},
      cwd: project.cwd,
      agent: 'lead',
      agents: { lead, ...developers(isEscalated ? config().models.escalation : config().models.developer) },
      permissionMode: 'acceptEdits',
      allowedTools: ['Bash(npm run:*)', 'Bash(npx tsc:*)'],
      // Without this the team lead starts a developer "in the background" and finishes without waiting for the report.
      env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' },
      hooks: denyEdits(
        project.cwd,
        { isForbidden: isTestFile, reason: 'Developers do not edit tests: that is the job of the test writer' },
        protectedFilesRule(project.protectedPaths),
      ),
    },
  });
}
