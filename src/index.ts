import { setInterval as sleep } from 'node:timers/promises'

import { BOARD_FILE, EVENTS_FILE, POLL_INTERVAL_MS, RUNS_DIR, TASK_SOURCE, TASKS_DIR, PROJECTS } from './config';
import { onEvent, printToConsole, writeRunFiles, writeToFile } from './events';
import { recoverInterrupted, runTask } from './pipeline';
import { createFileStore } from './store/files';
import { createGitHubStore, setupLabels } from './store/github';
import type { TaskStore } from './task';

function createStore(): TaskStore {
  if (TASK_SOURCE === 'github') return createGitHubStore(PROJECTS);
  if (TASK_SOURCE === 'files') return createFileStore(TASKS_DIR, BOARD_FILE);
  throw new Error(`unknown task source TASK_SOURCE="${TASK_SOURCE}", must be files or github`);
}


async function tick(store: TaskStore): Promise<boolean> {
  const [next] = await store.listBacklog();

  if (!next) return false;

  await runTask(next, store);

  return true;
}

onEvent(printToConsole);
onEvent(writeToFile(EVENTS_FILE));
onEvent(writeRunFiles(RUNS_DIR));

const store = createStore();

await recoverInterrupted(store);

const mode = process.argv[2] ?? 'once';

if (mode === 'once') {
  const worked = await tick(store);

  if (!worked) console.log('backlog is empty');
} else {
  console.log(`task source: ${TASK_SOURCE}, polling every ${POLL_INTERVAL_MS / 1000} s, Ctrl+C to stop`);

  while (true) {
    const worked = await tick(store);
    if (!worked) await sleep(POLL_INTERVAL_MS);
  }
}
