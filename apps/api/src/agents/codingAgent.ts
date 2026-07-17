import OpenAI from "openai";
import type {
  FunctionTool,
  ResponseFunctionToolCall,
} from "openai/resources/responses/responses.js";
import { config, requireOpenAiApiKey } from "../config";
import type { RoundContext } from "../repositories/interviewRepository";
import type { RunResult } from "../services/codeRunner";
import { normalizeCodeContent, normalizeInterviewContent } from "../lib/content";
import { buildCodingSkill } from "./skills/coding";
import { serializeCanvas } from "./systemDesignAgent";

const codingTools: FunctionTool[] = [
  {
    type: "function",
    name: "push_problem",
    description:
      "Display a complete Markdown problem on screen and load clean starter code into the editor. Use real newlines only, never HTML tags.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        statement: { type: "string" },
        language: {
          type: "string",
          enum: ["typescript", "javascript", "python"],
        },
        starterCode: { type: "string" },
        sampleTests: {
          type: "array",
          description:
            "2 to 4 runnable examples for the candidate's Test cases panel. Each code is one self-contained statement that calls the solution with the input and prints only the result; expectedOutput is the exact printed text.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              input: { type: "string" },
              expectedOutput: { type: "string" },
              code: { type: "string" },
            },
            required: ["name", "input", "expectedOutput", "code"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "statement", "language", "starterCode", "sampleTests"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "send_message",
    description:
      "Send one concise Markdown message using real newline characters, never HTML tags.",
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
  {
    type: "function",
    name: "end_round",
    description: "End the Coding round with the required scored report.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        scores: {
          type: "object",
          properties: {
            problem_solving: { type: "integer", minimum: 1, maximum: 5 },
            correctness: { type: "integer", minimum: 1, maximum: 5 },
            code_quality: { type: "integer", minimum: 1, maximum: 5 },
            complexity_analysis: { type: "integer", minimum: 1, maximum: 5 },
            communication: { type: "integer", minimum: 1, maximum: 5 },
          },
          required: [
            "problem_solving",
            "correctness",
            "code_quality",
            "complexity_analysis",
            "communication",
          ],
          additionalProperties: false,
        },
        strengths: { type: "array", items: { type: "string" } },
        concerns: { type: "array", items: { type: "string" } },
      },
      required: ["summary", "scores", "strengths", "concerns"],
      additionalProperties: false,
    },
  },
];

type ToolCall = ResponseFunctionToolCall;
export type CodingSampleTest = {
  name: string;
  input: string;
  expectedOutput: string;
  code: string;
};
export type CodingProblem = {
  title: string;
  statement: string;
  language: string;
  starterCode: string;
  sampleTests: CodingSampleTest[];
};

export function sanitizeSampleTests(raw: unknown): CodingSampleTest[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null,
    )
    .map((item) => ({
      name: typeof item.name === "string" ? item.name.trim() : "",
      input: typeof item.input === "string" ? item.input.trim() : "",
      expectedOutput:
        typeof item.expectedOutput === "string" ? item.expectedOutput.trim() : "",
      code:
        typeof item.code === "string"
          ? normalizeCodeContent(item.code).trim()
          : "",
    }))
    .filter((test) => test.name && test.code && test.expectedOutput)
    .slice(0, 5);
}
export type CodingTurn = {
  message?: string;
  problem?: CodingProblem;
  runRequest?: {
    callId: string;
    code: string;
    language: string;
    tests: string;
  };
  endReport?: {
    summary: string;
    scores: Record<string, number>;
    strengths: string[];
    concerns: string[];
  };
};
function client() {
  return new OpenAI({
    apiKey: requireOpenAiApiKey(),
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
    .filter(
      (line) => !line.trim().startsWith("//") && !line.trim().startsWith("#"),
    )
    .join("\n");
  return (
    code.includes("\n") &&
    code.trim().length >= 40 &&
    /(^|\n)\s*(export\s+)?(function|const|let|class|interface|type)\b/.test(
      executableLines,
    )
  );
}

function normalizeStarterCode(code: string) {
  const normalized = normalizeCodeContent(code);
  if (normalized.includes("\n")) return normalized;
  return normalized
    .replace(/;\s*/g, ";\n")
    .replace(/\{\s*/g, "{\n")
    .replace(/\}\s*/g, "}\n")
    .trim();
}

function normalizeProblemStatement(statement: string) {
  return normalizeInterviewContent(statement)
    .replace(/\s+(#{1,3}\s+)/g, "\n\n$1")
    .replace(/\*\*(Constraints|Example)\*\*/gi, "## $1")
    .replace(/\s+(-\s+)/g, "\n$1")
    .replace(/\s+(\d+\.\s+)/g, "\n$1")
    .replace(/```(?:typescript|ts)[ \t]*\n?/gi, "```typescript\n")
    .replace(/\s+```/g, "\n```")
    .trim();
}

async function requestCodingProblem(
  context: RoundContext,
  input: string,
): Promise<CodingProblem> {
  const response = await client().responses.create({
    model: config.model,
    instructions: buildCodingSkill(context),
    input,
    tools: codingTools,
    tool_choice: { type: "function", name: "push_problem" },
    parallel_tool_calls: false,
  });
  const call = calls(response).find((item) => item.name === "push_problem");
  if (!call) throw new Error("Coding agent did not provide a problem.");
  const parsed = JSON.parse(call.arguments) as CodingProblem;
  const problem = {
    ...parsed,
    title: normalizeInterviewContent(parsed.title).trim(),
    statement: normalizeProblemStatement(parsed.statement),
    starterCode: normalizeStarterCode(parsed.starterCode),
    sampleTests: sanitizeSampleTests(parsed.sampleTests),
  };
  if (
    !problem.language ||
    !problem.title ||
    !problem.statement.trim() ||
    !problem.starterCode.trim() ||
    !/constraint/i.test(problem.statement) ||
    !/example/i.test(problem.statement) ||
    !isRunnableStarterCode(problem.starterCode)
  )
    throw new Error("Coding agent provided an invalid problem.");
  return problem;
}

export async function createCodingStart(
  context: RoundContext,
): Promise<{ problem: CodingProblem; message: string }> {
  const problemInstruction =
    "Start the coding round. First call push_problem with a short title, a complete Markdown statement, and executable starter code. Use real newline characters only. Never use HTML tags such as <br>, <br/>, <p>, or </p>. statement must include a clear description, a Constraints section, and an Example section with sample input and output. starterCode must be actual multi-line TypeScript, not a title, pseudocode, comments, or problem prose. Include a typed function signature, a minimal implementation scaffold, and one console.log example that runs without external packages. Also include 2 to 4 sampleTests following the SAMPLE_TESTS rules: each code is one statement that calls the solution and prints only the result, with the exact expectedOutput. Do not call another tool.";
  let problem: CodingProblem;
  try {
    problem = await requestCodingProblem(context, problemInstruction);
  } catch {
    problem = await requestCodingProblem(
      context,
      "Retry the problem. The previous response was invalid. Return a title, Markdown statement with explicit **Constraints** and **Example** headings, executable TypeScript starter code containing a typed declaration and console.log example, plus 2 to 4 sampleTests where each code statement prints only the result and expectedOutput is the exact printed text.",
    );
  }
  const greetingResponse = await client().responses.create({
    model: config.model,
    instructions: buildCodingSkill(context),
    input: `The problem titled ${problem.title} is now visible on screen. Greet ${context.interview.candidateName} as Mateo and say, in one short sentence, that they should read it, then explain their approach and edge cases before writing code. Do not restate, summarize, or read the problem aloud.`,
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
  return {
    problem,
    message: args.content.trim(),
  };
}

export async function createCodingReply(
  context: RoundContext,
): Promise<CodingTurn> {
  const latestCandidateMessage =
    [...context.messages]
      .reverse()
      .find((message) => message.role === "candidate")?.content ?? "";
  const toolChoice = /\b(run|test|validate)\b/i.test(latestCandidateMessage)
    ? { type: "function" as const, name: "run_code" }
    : ("required" as const);
  const turnTools = context.workspace?.problemStatement
    ? codingTools.filter((tool) => tool.name !== "push_problem")
    : codingTools;
  let response = await client().responses.create({
    model: config.model,
    instructions: buildCodingSkill(context),
    input:
      "Respond to the candidate's latest message. If they ask you to run or validate their solution, call run_code with their current workspace code and your tests. Otherwise call send_message.",
    tools: turnTools,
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
          output: JSON.stringify(
            context.workspace
              ? {
                  problemTitle: context.workspace.problemTitle,
                  editorLanguage: context.workspace.editorLanguage,
                  editorCode: context.workspace.editorCode,
                  canvas:
                    serializeCanvas(
                      (context.workspace.canvasScene ?? []) as unknown[],
                    ) || "Canvas is empty.",
                  lastRun: context.workspace.lastRun,
                }
              : null,
          ),
        },
      ],
      tools: turnTools,
      tool_choice: "required",
      parallel_tool_calls: false,
    });
    call = calls(response)[0];
    if (!call)
      throw new Error(
        "Coding agent did not continue after reading the workspace.",
      );
  }
  if (call.name === "read_workspace")
    throw new Error(
      "Coding agent repeatedly requested the workspace without responding.",
    );
  const args = JSON.parse(call.arguments) as Record<string, unknown>;
  if (
    call.name === "end_round" &&
    typeof args.summary === "string" &&
    typeof args.scores === "object" &&
    args.scores &&
    Array.isArray(args.strengths) &&
    Array.isArray(args.concerns)
  )
    return {
      endReport: {
        summary: args.summary,
        scores: args.scores as Record<string, number>,
        strengths: args.strengths.filter(
          (x): x is string => typeof x === "string",
        ),
        concerns: args.concerns.filter(
          (x): x is string => typeof x === "string",
        ),
      },
    };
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
    call.name === "push_problem" &&
    typeof args.title === "string" &&
    typeof args.statement === "string" &&
    typeof args.language === "string" &&
    typeof args.starterCode === "string"
  ) {
    const problem = {
      title: normalizeInterviewContent(args.title).trim(),
      statement: normalizeProblemStatement(args.statement),
      language: args.language,
      starterCode: normalizeStarterCode(args.starterCode),
      sampleTests: sanitizeSampleTests(args.sampleTests),
    };
    const followup = await client().responses.create({
      model: config.model,
      instructions: buildCodingSkill(context),
      input: `You have put a new problem on screen titled ${problem.title}. Give one short message telling the candidate to read it and ask if anything is unclear. Do not repeat the statement.`,
      tools: codingTools,
      tool_choice: { type: "function", name: "send_message" },
      parallel_tool_calls: false,
    });
    const followupCall = calls(followup).find(
      (item) => item.name === "send_message",
    );
    if (!followupCall)
      throw new Error(
        "Coding agent did not respond after updating the editor.",
      );
    const followupArgs = JSON.parse(followupCall.arguments) as {
      content?: unknown;
    };
    if (
      typeof followupArgs.content !== "string" ||
      !followupArgs.content.trim()
    )
      throw new Error("Coding agent returned an invalid follow-up message.");
    return { problem, message: followupArgs.content.trim() };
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
    input: `The sandbox produced this real result: ${JSON.stringify(result)}. Report it factually and briefly: which inputs passed and which failed, with the actual versus expected output. Do not explain the cause, do not suggest the fix, and do not reveal the next step. End by asking the candidate one question about what they think is happening, following your HINT POLICY.`,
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
