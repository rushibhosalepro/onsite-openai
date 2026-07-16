import OpenAI from "openai";
import type {
  FunctionTool,
  ResponseFunctionToolCall,
} from "openai/resources/responses/responses";
import { config, requireOpenAiApiKey } from "../config";
import type { RoundContext } from "../repositories/interviewRepository";
import type { RunResult } from "../services/codeRunner";
import { normalizeInterviewContent } from "../lib/content";
import { buildCodingSkill } from "./skills/coding";

const codingTools: FunctionTool[] = [
  {
    type: "function",
    name: "push_editor_task",
    description: "Load a Markdown task and valid, multi-line starter code. Use real newlines only, never HTML tags.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        task: { type: "string" },
        language: {
          type: "string",
          enum: ["typescript", "javascript", "python"],
        },
        starterCode: { type: "string" },
      },
      required: ["task", "language", "starterCode"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "send_message",
    description: "Send one concise Markdown message using real newline characters, never HTML tags.",
    strict: true,
    parameters: {
      type: "object",
      properties: { content: { type: "string" } },
      required: ["content"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "read_workspace",
    description:
      "Read the candidate's latest workspace before giving feedback.",
    strict: true,
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "run_code",
    description:
      "Run candidate code with your own test harness. Tests must be valid code appended to the candidate solution.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        code: { type: "string" },
        language: {
          type: "string",
          enum: ["typescript", "javascript", "python"],
        },
        tests: { type: "string" },
      },
      required: ["code", "language", "tests"],
      additionalProperties: false,
    },
  },
  { type: "function", name: "end_round", description: "End the Coding round with the required scored report.", strict: true, parameters: { type: "object", properties: { summary: { type: "string" }, scores: { type: "object", properties: { problem_solving: { type: "integer", minimum: 1, maximum: 5 }, correctness: { type: "integer", minimum: 1, maximum: 5 }, code_quality: { type: "integer", minimum: 1, maximum: 5 }, complexity_analysis: { type: "integer", minimum: 1, maximum: 5 }, communication: { type: "integer", minimum: 1, maximum: 5 } }, required: ["problem_solving", "correctness", "code_quality", "complexity_analysis", "communication"], additionalProperties: false }, strengths: { type: "array", items: { type: "string" } }, concerns: { type: "array", items: { type: "string" } } }, required: ["summary", "scores", "strengths", "concerns"], additionalProperties: false } },
];

type ToolCall = ResponseFunctionToolCall;
export type EditorTask = {
  task: string;
  language: string;
  starterCode: string;
};
export type CodingTurn = {
  message?: string;
  editorTask?: EditorTask;
  runRequest?: {
    callId: string;
    code: string;
    language: string;
    tests: string;
  };
  endReport?: { summary: string; scores: Record<string, number>; strengths: string[]; concerns: string[] };
};
function client() {
  return new OpenAI({
    apiKey: requireOpenAiApiKey(),
    baseURL: "https://openrouter.ai/api/v1",
  });
}
function calls(response: { output: unknown[] }) {
  return response.output.filter(
    (item): item is ToolCall =>
      typeof item === "object" &&
      item !== null &&
      "type" in item &&
      (item as ToolCall).type === "function_call",
  );
}

function isRunnableStarterCode(code: string) {
  const executableLines = code
    .split("\n")
    .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("#"))
    .join("\n");
  return code.includes("\n") && code.trim().length >= 40 && /(^|\n)\s*(export\s+)?(function|const|let|class|interface|type)\b/.test(executableLines);
}

function isCompleteTask(task: string) {
  return /constraint/i.test(task) && /example/i.test(task);
}

export function formatCodingProblem(task: string) {
  return `## Coding challenge\n\n${task}`;
}

function normalizeStarterCode(code: string) {
  const normalized = normalizeInterviewContent(code);
  if (normalized.includes("\n")) return normalized;
  return normalized
    .replace(/;\s*/g, ";\n")
    .replace(/\{\s*/g, "{\n")
    .replace(/\}\s*/g, "}\n")
    .trim();
}

function normalizeCodingTask(task: string) {
  return normalizeInterviewContent(task)
    .replace(/\s+(#{1,3}\s+)/g, "\n\n$1")
    .replace(/\*\*(Constraints|Example)\*\*/gi, "## $1")
    .replace(/\s+(-\s+)/g, "\n$1")
    .replace(/\s+(\d+\.\s+)/g, "\n$1")
    .replace(/```(typescript|ts)?\s*/gi, "```typescript\n")
    .replace(/\s+```/g, "\n```")
    .trim();
}

async function requestEditorTask(context: RoundContext, input: string): Promise<EditorTask> {
  const response = await client().responses.create({ model: config.model, instructions: buildCodingSkill(context), input, tools: codingTools, tool_choice: { type: "function", name: "push_editor_task" }, parallel_tool_calls: false });
  const call = calls(response).find((item) => item.name === "push_editor_task");
  if (!call) throw new Error("Coding agent did not provide an editor task.");
  const parsed = JSON.parse(call.arguments) as EditorTask;
  const task = { ...parsed, task: normalizeCodingTask(parsed.task), starterCode: normalizeStarterCode(parsed.starterCode) };
  if (!task.language || !task.task.trim() || !task.starterCode.trim()) throw new Error("Coding agent provided an invalid editor task.");
  return task;
}

export async function createCodingStart(
  context: RoundContext,
): Promise<{ editorTask: EditorTask; message: string }> {
  const taskInstruction = "Start the coding round. First call push_editor_task with a complete Markdown task and executable starter code. Use real newline characters only. Never use HTML tags such as <br>, <br/>, <p>, or </p>. task must include a clear problem statement, a Constraints section, and an Example section with sample input and output. starterCode must be actual multi-line TypeScript, not a title, pseudocode, comments, or problem prose. Include a typed function signature, a minimal implementation scaffold, and one console.log example that runs without external packages. Do not call another tool.";
  let task: EditorTask;
  try {
    task = await requestEditorTask(context, taskInstruction);
  } catch {
    task = await requestEditorTask(context, "Retry the editor task. The previous task was invalid. Return Markdown with explicit **Constraints** and **Example** headings, plus executable TypeScript starter code containing a typed declaration and console.log example.");
  }
  const greetingResponse = await client().responses.create({
    model: config.model,
    instructions: buildCodingSkill(context),
    input: `The editor now contains this task:\n${task.task}\nGreet ${context.interview.candidateName} as Mateo, say you are running the Coding round, and introduce the task in one concise message.`,
    tools: codingTools,
    tool_choice: { type: "function", name: "send_message" },
    parallel_tool_calls: false,
  });
  const greetingCall = calls(greetingResponse).find(
    (call) => call.name === "send_message",
  );
  if (!greetingCall) throw new Error("Coding agent did not send a greeting.");
  const args = JSON.parse(greetingCall.arguments) as { content?: unknown };
  if (typeof args.content !== "string" || !args.content.trim())
    throw new Error("Coding agent returned an invalid greeting.");
  return { editorTask: task, message: `${args.content.trim()}\n\n${formatCodingProblem(task.task)}` };
}

export async function createCodingReply(
  context: RoundContext,
): Promise<CodingTurn> {
  const latestCandidateMessage = [...context.messages]
    .reverse()
    .find((message) => message.role === "candidate")?.content ?? "";
  const toolChoice = /\b(run|test|validate)\b/i.test(latestCandidateMessage)
    ? { type: "function" as const, name: "run_code" }
    : "required" as const;
  let response = await client().responses.create({
    model: config.model,
    instructions: buildCodingSkill(context),
    input:
      "Respond to the candidate's latest message. If they ask you to run or validate their solution, call run_code with their current workspace code and your tests. Otherwise call send_message.",
    tools: codingTools,
    tool_choice: toolChoice,
    parallel_tool_calls: false,
  });
  let call = calls(response)[0];
  if (!call) throw new Error("Coding agent did not call a tool.");
  for (let reads = 0; call.name === "read_workspace" && reads < 3; reads += 1) {
    response = await client().responses.create({
      model: config.model,
      previous_response_id: response.id,
      input: [
        {
          type: "function_call_output",
          call_id: call.call_id,
          output: JSON.stringify(context.workspace),
        },
      ],
      tools: codingTools,
      tool_choice: "required",
      parallel_tool_calls: false,
    });
    call = calls(response)[0];
    if (!call)
      throw new Error(
        "Coding agent did not continue after reading the workspace.",
      );
  }
  if (call.name === "read_workspace") throw new Error("Coding agent repeatedly requested the workspace without responding.");
  const args = JSON.parse(call.arguments) as Record<string, unknown>;
  if (call.name === "end_round" && typeof args.summary === "string" && typeof args.scores === "object" && args.scores && Array.isArray(args.strengths) && Array.isArray(args.concerns)) return { endReport: { summary: args.summary, scores: args.scores as Record<string, number>, strengths: args.strengths.filter((x): x is string => typeof x === "string"), concerns: args.concerns.filter((x): x is string => typeof x === "string") } };
  if (call.name === "send_message" && typeof args.content === "string")
    return { message: args.content.trim() };
  if (
    call.name === "run_code" &&
    typeof args.code === "string" &&
    typeof args.language === "string" &&
    typeof args.tests === "string"
  )
    return {
      runRequest: {
        callId: call.call_id,
        code: args.code,
        language: args.language,
        tests: args.tests,
      },
    };
  if (
    call.name === "push_editor_task" &&
    typeof args.task === "string" &&
    typeof args.language === "string" &&
    typeof args.starterCode === "string"
  ) {
    const editorTask = {
        task: args.task,
        language: args.language,
        starterCode: args.starterCode,
    };
    const followup = await client().responses.create({
      model: config.model,
      instructions: buildCodingSkill(context),
      input: `You have updated the editor with this task: ${editorTask.task}. Now answer the candidate's latest message with one concise helpful response.`,
      tools: codingTools,
      tool_choice: { type: "function", name: "send_message" },
      parallel_tool_calls: false,
    });
    const followupCall = calls(followup).find((item) => item.name === "send_message");
    if (!followupCall) throw new Error("Coding agent did not respond after updating the editor.");
    const followupArgs = JSON.parse(followupCall.arguments) as { content?: unknown };
    if (typeof followupArgs.content !== "string" || !followupArgs.content.trim()) throw new Error("Coding agent returned an invalid follow-up message.");
    return { editorTask, message: followupArgs.content.trim() };
  }
  throw new Error("Coding agent made an invalid tool call.");
}

export async function summarizeCodingRun(
  context: RoundContext,
  result: RunResult,
): Promise<string> {
  const response = await client().responses.create({
    model: config.model,
    instructions: buildCodingSkill(context),
    input: `The sandbox produced this real result: ${JSON.stringify(result)}. Explain it briefly and give the next best step.`,
    tools: codingTools,
    tool_choice: { type: "function", name: "send_message" },
    parallel_tool_calls: false,
  });
  const call = calls(response).find((item) => item.name === "send_message");
  if (!call) throw new Error("Coding agent did not explain the run result.");
  const args = JSON.parse(call.arguments) as { content?: unknown };
  if (typeof args.content !== "string" || !args.content.trim())
    throw new Error("Coding agent returned an invalid run explanation.");
  return args.content.trim();
}
