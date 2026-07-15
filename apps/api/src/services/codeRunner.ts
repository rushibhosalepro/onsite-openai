import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../config";

export type RunResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut?: boolean;
};

export async function runJavaScript(code: string): Promise<RunResult> {
  const startedAt = Date.now();
  const directory = join(tmpdir(), `onsite-${crypto.randomUUID()}`);
  const file = join(directory, "solution.js");
  await mkdir(directory, { recursive: true });
  await Bun.write(file, code);
  const child = Bun.spawn([process.execPath, file], {
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "" },
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, config.codeTimeoutMs);
  try {
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    await child.exited;
    return {
      ok: !timedOut && child.exitCode === 0,
      stdout: stdout.slice(0, config.maxCodeOutputChars),
      stderr: stderr.slice(0, config.maxCodeOutputChars),
      durationMs: Date.now() - startedAt,
      ...(timedOut ? { timedOut: true } : {}),
    };
  } finally {
    clearTimeout(timeout);
    await rm(directory, { recursive: true, force: true });
  }
}
