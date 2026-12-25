import { exec, execFile } from 'node:child_process';

const COMMAND_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL_CHARS = 3_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

export interface ShellResult {
  ok: boolean;
  output: string;
}

/** A command from the config (npm test, npm run check). A failure is data for us, not a crash. */
export function run(command: string, cwd: string): Promise<ShellResult> {
  return new Promise((resolve) => {
    exec(command, { cwd, timeout: COMMAND_TIMEOUT_MS }, (error, stdout, stderr) => {
      const output = `${stdout}\n${stderr}`.trim().slice(-OUTPUT_TAIL_CHARS);
      resolve({ ok: error === null, output });
    });
  });
}

/**
 * Program + argument list, no shell. A task title or issue text
 * goes into the command as a single argument and cannot become "; rm -rf".
 */
export function runFile(file: string, args: string[], cwd: string): Promise<ShellResult> {
  return new Promise((resolve) => {
    const options = { cwd, timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES };
    execFile(file, args, options, (error, stdout, stderr) => {
      resolve({ ok: error === null, output: error === null ? stdout.trim() : `${stdout}\n${stderr}`.trim() });
    });
  });
}

export async function mustRunFile(file: string, args: string[], cwd: string): Promise<string> {
  const result = await runFile(file, args, cwd);
  if (!result.ok) throw new Error(`command failed: ${file} ${args.join(' ')}\n${result.output}`);
  return result.output;
}