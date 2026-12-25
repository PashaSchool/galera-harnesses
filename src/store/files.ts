import fs from 'node:fs/promises';
import path from 'node:path';

import matter from 'gray-matter';
import { z } from 'zod';

import {STATUSES, type Status, type Task, type TaskStore} from '../task'


const LOG_HEADING = '## Log';

const TaskMeta = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  project: z.string().min(1),
  status: z.enum(STATUSES).default('backlog'),
});
type TaskMeta = z.infer<typeof TaskMeta>;

interface TaskFile {
  file: string;
  meta: TaskMeta;
  body: string;
}

async function readTaskFiles(dir: string): Promise<TaskFile[]> {
  const names = (await fs.readdir(dir)).filter((name) => name.endsWith('.md')).sort();
  const files: TaskFile[] = [];

  for (const name of names) {
    const file = path.join(dir, name);
    const parsed = matter(await fs.readFile(file, 'utf8'));
    const meta = TaskMeta.safeParse(parsed.data);

    if (!meta.success) {
      console.warn(`skipping ${name}: ${meta.error.issues[0]?.message}`);
      continue;
    }

    files.push({ file, meta: meta.data, body: parsed.content });
  }

  return files;
}

function boardMarkdown(files: TaskFile[]): string {
  const columns = STATUSES.map((status) => {
    const rows = files
      .filter((taskFile) => taskFile.meta.status === status)
      .map((taskFile) => `- [[${path.basename(taskFile.file, '.md')}]] · ${taskFile.meta.project}`);
    return `## ${status} (${rows.length})\n${rows.join('\n')}`;
  });

  return `# Board\n\n${columns.join('\n\n')}\n`;
}

function toTask({ meta, body }: TaskFile): Task {
  return { id: meta.id, title: meta.title, project: meta.project, description: body.split(LOG_HEADING)[0] ?? '' };
}

/** Tasks as markdown files with front matter. Same as in section 1, only behind the TaskStore seam. */
export function createFileStore(dir: string, boardFile: string): TaskStore {
  async function listWithStatus(status: Status): Promise<Task[]> {
    const files = await readTaskFiles(dir);
    await fs.writeFile(boardFile, boardMarkdown(files));
    return files.filter((taskFile) => taskFile.meta.status === status).map(toTask);
  }

  async function update(task: Task, change: (taskFile: TaskFile) => void): Promise<void> {
    const files = await readTaskFiles(dir);
    const taskFile = files.find((candidate) => candidate.meta.id === task.id);

    if (!taskFile) throw new Error(`task file ${task.id} disappeared`);

    change(taskFile);

    await fs.writeFile(taskFile.file, matter.stringify(taskFile.body, taskFile.meta));
    await fs.writeFile(boardFile, boardMarkdown(files));
  }

  return {
    listBacklog: () => listWithStatus('backlog'),
    listInProgress: () => listWithStatus('in-progress'),
    setStatus(task, status) {
      return update(task, (taskFile) => {
        taskFile.meta.status = status;
      });
    },
    log(task, line) {
      const time = new Date().toISOString().slice(0, 16).replace('T', ' ');
      return update(task, (taskFile) => {
        const body = taskFile.body.includes(LOG_HEADING) ? taskFile.body : `${taskFile.body.trimEnd()}\n\n${LOG_HEADING}\n`;
        taskFile.body = `${body.trimEnd()}\n\n### ${time}\n${line}\n`;
      });
    },
  };
}
