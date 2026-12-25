import fs from 'node:fs';
import path from 'node:path';

import type { Status } from './task';

export type StepName = 'lead' | 'check' | 'test-writer' | 'tests-bite' | 'tests' | 'reviewer';

export type PipelineEvent =
  | { type: 'task.started'; taskId: string; title: string }
  | { type: 'attempt.started'; taskId: string; attempt: number }
  | { type: 'step.started'; taskId: string; step: StepName }
  | { type: 'step.finished'; taskId: string; step: StepName; ok: boolean; costUsd: number; note: string }
  | { type: 'agent.tool'; taskId: string; agent: string; tool: string; target: string }
  | { type: 'agent.text'; taskId: string; agent: string; text: string }
  | { type: 'agent.denied'; taskId: string; agent: string; tool: string; target: string }
  | { type: 'task.finished'; taskId: string; status: Status; costUsd: number };

export type StampedEvent = PipelineEvent & { at: string };
type Listener = (event: StampedEvent) => void;

const listeners: Listener[] = [];

export function onEvent(listener: Listener): Listener {
  listeners.push(listener);

  return () => listeners.splice(listeners.indexOf(listener), 1)
}

export function emit(event: PipelineEvent): void {
  const stamped: StampedEvent = { ...event, at: new Date().toISOString() };

  for (const listener of listeners) {
    listener(stamped)
  }
}


export function printToConsole(event: StampedEvent): void {
  if (event.type === 'task.started') console.log(`▶ ${event.taskId} ${event.title}`);
  if (event.type === 'attempt.started') console.log(` attempt ${event.attempt}`);
  if (event.type === 'agent.tool') console.log(`    [${event.agent}] ${event.tool} ${event.target}`);
  if (event.type === 'agent.denied') console.log(`    [${event.agent}] DENIED: ${event.tool} ${event.target}`);
  if (event.type === 'step.finished') {
    const cost = event.costUsd > 0 ? ` $${event.costUsd.toFixed(2)}` : '';
    console.log(`  ${event.ok ? '✓' : '✗'} ${event.step}${cost} ${event.note}`);
  }
  if (event.type === 'task.finished') console.log(`■ ${event.taskId} → ${event.status} ($${event.costUsd.toFixed(2)})`);
}

export function writeToFile(file: string): Listener {
  fs.mkdirSync(path.dirname(file), { recursive: true });

  return (event) => fs.appendFileSync(file, `${JSON.stringify(event)}\n`);
}

export function writeRunFiles(dir: string): Listener {
  const fileByTask = new Map<string, string>();

  return (event) => {

      if (event.type === 'task.started') {
        const file = path.join(dir, event.taskId, `${event.at.replaceAll(':', '-')}.jsonl`);

        fs.mkdirSync(path.dirname(file), { recursive: true });
        fileByTask.set(event.taskId, file);
      }

      const file = fileByTask.get(event.taskId);
      if (file) fs.appendFileSync(file, `${JSON.stringify(event)}\n`);
    };
}
