
export const STATUSES = ["backlog", "in-progress", "review", "done", "failed"] as const;
export type Status = (typeof STATUSES)[number];

export interface Task {
  id: string;
  title: string;
  description: string;
  project: string;
}

export interface TaskStore {
  listBacklog(): Promise<Task[]>;
  /** Tasks the pipeline took and did not finish. Needed to clean up after an interruption. */
  listInProgress(): Promise<Task[]>;
  setStatus(task: Task, status: Status): Promise<void>;
  log(task: Task, line: string): Promise<void>;
}

const CRITERIA_HEADING = /^##\s+Acceptance criteria\s*$/m;

/** What the agent sees: title and description. */
export function taskBrief(task: Task): string {
  return `# ${task.title}\n\n${task.description.trim()}`;
}

/** A cheap check before spending money: without criteria the acceptance reviewer has nothing to verify. */
export function findTaskProblem(task: Task): string | null {
  const [, criteria] = task.description.split(CRITERIA_HEADING);

  if (criteria === undefined) return 'the task has no "## Acceptance criteria" section';

  if (!/^\s*[-*]\s+\S/m.test(criteria)) return 'the "Acceptance criteria" section has no items';

  return null;
}
