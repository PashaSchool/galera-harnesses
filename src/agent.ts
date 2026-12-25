import {query, type Options} from '@anthropic-ai/claude-agent-sdk'
import { MAX_BUDGET_USD_PER_RUN, MAX_TURNS_PER_RUN } from './config'

import { emit } from './events'

export interface AgentRun {
    prompt: string;
    label: string;
    taskId: string;
    options: Options;
}

export interface AgentResult {
    ok: boolean;
    text: string;
    structured: unknown;
    costUsd: number;
}

export class AgentFailure extends Error { };

interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface TextBlock {
  type: 'text';
  text: string;
}

const SUBAGENT_TOOL = "Agent"
const TARGET_MAX_CHARS = 60;
const TEXT_MAX_CHARS = 300;

export async function runAgent({ taskId, label, prompt, options }: AgentRun): Promise<AgentResult> {
  const stream = query({
    prompt,
    options: { settingSources: ['project'], maxBudgetUsd: MAX_BUDGET_USD_PER_RUN, maxTurns: MAX_TURNS_PER_RUN, ...options },
  });
  // Agent tool call id → name of the subagent it started.
  const subagentByCallId = new Map<string, string>();

  for await (const message of stream) {
    if (message.type === 'assistant') {
      const subagent = subagentByCallId.get(message.parent_tool_use_id ?? '');
      const agent = subagent ? `${label} → ${subagent}` : label;
      const content: unknown[] = Array.isArray(message.message.content) ? message.message.content : [];

      for (const block of content.filter(isText)) {
        emit({ type: 'agent.text', taskId, agent, text: block.text.slice(0, TEXT_MAX_CHARS) });
      }
      for (const block of content.filter(isToolUse)) {
        if (block.name === SUBAGENT_TOOL) subagentByCallId.set(block.id, String(block.input.subagent_type));

        emit({ type: 'agent.tool', taskId, agent, tool: block.name, target: describeTarget(block.input) });
      }
    }

    if (message.type !== 'result') continue;

    for (const denial of message.permission_denials) {
      const input = (denial.tool_input ?? {}) as Record<string, unknown>;

      emit({ type: 'agent.denied', taskId, agent: label, tool: denial.tool_name, target: describeTarget(input) });
    }

    if (message.subtype === 'success') {
      return { ok: true, text: message.result, structured: message.structured_output, costUsd: message.total_cost_usd };
    }

    return { ok: false, text: `agent stopped: ${message.subtype}`, structured: undefined, costUsd: message.total_cost_usd };
  }

  return { ok: false, text: 'agent returned no result', structured: undefined, costUsd: 0 };
}

function isToolUse(block: unknown): block is ToolUseBlock {
  return (block as ToolUseBlock | null)?.type === 'tool_use';
}

function isText(block: unknown): block is TextBlock {
  return (block as TextBlock | null)?.type === 'text';
}

/** Briefly, what the tool is working on: a file, a command or a subagent name. */
function describeTarget(input: Record<string, unknown>): string {
  if (typeof input.file_path === 'string') return input.file_path.split('/').slice(-2).join('/');

  const target = input.command ?? input.subagent_type ?? input.pattern ?? '';

  return String(target).split('\n')[0]!.slice(0, TARGET_MAX_CHARS);
};
