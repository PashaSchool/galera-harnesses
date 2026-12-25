import type { Status, Task, TaskStore } from '../task';

export interface MemoryStore extends TaskStore {
  statusOf(task: Task): Status | undefined;
  logsOf(task: Task): string[];
}


export function createMemoryStore(tasks: Task[], initial: Status = 'backlog'): MemoryStore {
  const statuses = new Map(tasks.map((task) => [task.id, initial]));
  const logs = new Map<string, string[]>();
  const withStatus = async (status: Status) => tasks.filter((task) => statuses.get(task.id) === status);

  return {
    listBacklog: () => withStatus('backlog'),
    listInProgress: () => withStatus('in-progress'),
    async setStatus(task, status) {
      statuses.set(task.id, status);
    },
    async log(task, line) {
      logs.set(task.id, [...(logs.get(task.id) ?? []), line]);
    },
    statusOf: (task) => statuses.get(task.id),
    logsOf: (task) => logs.get(task.id) ?? [],
  };
}
