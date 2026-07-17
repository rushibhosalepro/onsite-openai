import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../config";

export type RunResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut?: boolean;
};

type SupportedLanguage = "javascript" | "typescript" | "python";

function normalizeLanguage(language: string | undefined): SupportedLanguage {
  if (language === "python") return "python";
  if (language === "javascript") return "javascript";
  return "typescript";
}

export async function runCode(
  code: string,
  language?: string,
): Promise<RunResult> {
  const startedAt = Date.now();
  const directory = join(tmpdir(), `onsite-${crypto.randomUUID()}`);
  const runtimeLanguage = normalizeLanguage(language);
  const extension = runtimeLanguage === "python" ? "py" : runtimeLanguage === "typescript" ? "ts" : "js";
  const file = join(directory, `solution.${extension}`);
  await mkdir(directory, { recursive: true });
  await Bun.write(file, code);
  const command = runtimeLanguage === "python" ? ["python", file] : [process.execPath, file];
  const child = Bun.spawn(command, {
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
      exitCode: child.exitCode,
      durationMs: Date.now() - startedAt,
      ...(timedOut ? { timedOut: true } : {}),
    };
  } finally {
    clearTimeout(timeout);
    await rm(directory, { recursive: true, force: true });
  }
}
