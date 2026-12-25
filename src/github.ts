import { z } from 'zod';

import { mustRunFile } from './shell';

/** All GitHub calls go through the `gh` CLI: it is already logged in, no tokens are needed in code. */
const gh = (...args: string[]) => mustRunFile('gh', args, process.cwd());

const Issue = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().transform((body) => body ?? ''),
  labels: z.array(z.object({ name: z.string() })),
});
export type Issue = z.infer<typeof Issue>;

const ISSUE_FIELDS = 'number,title,body,labels';
const ISSUES_PER_POLL = '20';

export async function listIssues(repo: string, label: string): Promise<Issue[]> {
  const json = await gh('issue', 'list', '--repo', repo, '--label', label, '--state', 'open', '--json', ISSUE_FIELDS, '--limit', ISSUES_PER_POLL);
  return z.array(Issue).parse(JSON.parse(json));
}

export async function issueLabels(repo: string, issueNumber: string): Promise<string[]> {
  const json = await gh('issue', 'view', issueNumber, '--repo', repo, '--json', ISSUE_FIELDS);
  return Issue.parse(JSON.parse(json)).labels.map((label) => label.name);
}

export interface LabelChange {
  add: string;
  remove: string[];
}

export async function changeLabels(repo: string, issueNumber: string, change: LabelChange): Promise<void> {
  const removals = change.remove.flatMap((label) => ['--remove-label', label]);
  await gh('issue', 'edit', issueNumber, '--repo', repo, '--add-label', change.add, ...removals);
}

export async function commentOnIssue(repo: string, issueNumber: string, body: string): Promise<void> {
  await gh('issue', 'comment', issueNumber, '--repo', repo, '--body', body);
}

export interface LabelSpec {
  name: string;
  color: string;
  description: string;
}

export async function ensureLabel(repo: string, label: LabelSpec): Promise<void> {
  await gh('label', 'create', label.name, '--repo', repo, '--color', label.color, '--description', label.description, '--force');
}

export interface PullRequestDraft {
  branch: string;
  title: string;
  body: string;
}

/** Returns the URL of the created pull request. */
export function openPullRequest(repo: string, draft: PullRequestDraft): Promise<string> {
  return gh('pr', 'create', '--repo', repo, '--head', draft.branch, '--title', draft.title, '--body', draft.body);
}

/** A review comment. Neither approve nor request changes: GitHub does not let you approve or reject your own PR. */
export async function commentReview(pullRequestUrl: string, body: string): Promise<void> {
  await gh('pr', 'review', pullRequestUrl, '--comment', '--body', body);
}
