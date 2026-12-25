import { setInterval as sleep } from 'node:timers/promises'

import { config } from './config';
import { onEvent, printToConsole, writeRunFiles, writeToFile } from './events';
import { recoverInterrupted, runTask } from './pipeline';
import { createFileStore } from './store/files';
import { createGitHubStore, setupLabels } from './store/github';
import type { TaskStore } from './task';

const { taskSource, pollIntervalMs, paths, projects } = config();

function createStore(): TaskStore {
  if (taskSource === 'github') return createGitHubStore(projects);
  return createFileStore(paths.tasksDir, paths.boardFile);
}


async function tick(store: TaskStore): Promise<boolean> {
  const [next] = await store.listBacklog();

  if (!next) return false;

  await runTask(next, store);

  return true;
}

onEvent(printToConsole);
onEvent(writeToFile(paths.eventsFile));
onEvent(writeRunFiles(paths.runsDir));

const store = createStore();

await recoverInterrupted(store);

const mode = process.argv[2] ?? 'once';

if (mode === 'once') {
  const worked = await tick(store);

  if (!worked) console.log('backlog is empty');
} else {
  console.log(`task source: ${taskSource}, polling every ${pollIntervalMs / 1000} s, Ctrl+C to stop`);

  while (true) {
    const worked = await tick(store);
    if (!worked) await sleep(pollIntervalMs);
  }
}
