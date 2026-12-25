import type { Project } from '../config';
import { changeLabels, commentOnIssue, ensureLabel, issueLabels, listIssues, type LabelSpec } from '../github';
import type { Status, Task, TaskStore } from '../task';

const LABEL_PREFIX = 'agent:';

/** A task status is a label on the issue. There is no `done` here: GitHub closes the issue itself when you merge the pull request. */
const STATUS_LABELS: Record<Exclude<Status, 'done'>, LabelSpec> = {
  backlog: { name: 'agent:backlog', color: 'c5def5', description: 'Waiting for agents' },
  'in-progress': { name: 'agent:in-progress', color: 'fbca04', description: 'Agents are working' },
  review: { name: 'agent:review', color: '0e8a16', description: 'Pull request is waiting for a human' },
  failed: { name: 'agent:failed', color: 'd93f0b', description: 'Agents failed, a human is needed' },
};

export async function setupLabels(projects: Record<string, Project>): Promise<void> {
  for (const project of Object.values(projects)) {
    if (!project.repo) continue;
    for (const label of Object.values(STATUS_LABELS)) await ensureLabel(project.repo, label);
    console.log(`labels created in ${project.repo}`);
  }
}

export function createGitHubStore(projects: Record<string, Project>): TaskStore {
  function repoOf(task: Task): string {
    const repo = projects[task.project]?.repo;
    if (!repo) throw new Error(`project "${task.project}" has no repo configured`);
    return repo;
  }

  async function listWithStatus(status: 'backlog' | 'in-progress'): Promise<Task[]> {
    const tasks: Task[] = [];
    for (const [name, project] of Object.entries(projects)) {
      if (!project.repo) continue;
      const issues = await listIssues(project.repo, STATUS_LABELS[status].name);
      for (const issue of issues.sort((a, b) => a.number - b.number)) {
        tasks.push({ id: String(issue.number), title: issue.title, description: issue.body, project: name });
      }
    }
    return tasks;
  }

  return {
    listBacklog: () => listWithStatus('backlog'),
    listInProgress: () => listWithStatus('in-progress'),
    async setStatus(task, status) {
      if (status === 'done') return;
      const repo = repoOf(task);
      const add = STATUS_LABELS[status].name;
      const current = await issueLabels(repo, task.id);
      const remove = current.filter((label) => label.startsWith(LABEL_PREFIX) && label !== add);
      await changeLabels(repo, task.id, { add, remove });
    },
    log(task, line) {
      return commentOnIssue(repoOf(task), task.id, line);
    },
  };
}
