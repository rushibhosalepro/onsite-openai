import OpenAI from "openai";
import type {
  FunctionTool,
  ResponseFunctionToolCall,
} from "openai/resources/responses/responses.js";
import { requireOpenAiApiKey, config } from "../config";
import type { HrRoundContext } from "../repositories/interviewRepository";
import { buildHrSkill } from "./skills/hr";

const hrTools: FunctionTool[] = [
  {
    type: "function",
    name: "send_message",
    description: "Deliver one concise interviewer message to the candidate.",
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
    name: "end_round",
    description:
      "Request completion of the HR round after its objectives are met.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        scores: {
          type: "object",
          properties: {
            communication: { type: "integer", minimum: 1, maximum: 5 },
            motivation_and_fit: { type: "integer", minimum: 1, maximum: 5 },
            behavioral_evidence: { type: "integer", minimum: 1, maximum: 5 },
            self_awareness: { type: "integer", minimum: 1, maximum: 5 },
          },
          required: [
            "communication",
            "motivation_and_fit",
            "behavioral_evidence",
            "self_awareness",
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

export type AgentEndRound = {
  kind: "end_round";
  report: {
    summary: string;
    scores: Record<string, number>;
    strengths: string[];
    concerns: string[];
  };
};
export type AgentMessage = { kind: "message"; content: string };

function client() {
  return new OpenAI({
    apiKey: requireOpenAiApiKey(),
  });
}

async function runHrAgent(
  context: HrRoundContext,
  instruction: string,
): Promise<AgentMessage | AgentEndRound> {
  const response = await client().responses.create({
    model: config.model,
    instructions: buildHrSkill(context),
    input: instruction,
    tools: hrTools,
    tool_choice: "required",
    parallel_tool_calls: false,
  });
  const call = response.output.find(
    (item): item is ResponseFunctionToolCall => item.type === "function_call",
  );
  if (!call) throw new Error("HR agent did not call a tool.");
  const args = JSON.parse(call.arguments) as Record<string, unknown>;
  if (call.name === "end_round") {
    const dimensions = [
      "communication",
      "motivation_and_fit",
      "behavioral_evidence",
      "self_awareness",
    ];
    if (
      typeof args.summary !== "string" ||
      !Array.isArray(args.strengths) ||
      !Array.isArray(args.concerns) ||
      typeof args.scores !== "object" ||
      !args.scores ||
      Object.keys(args.scores as object).join(",") !== dimensions.join(",") ||
      !dimensions.every((key) =>
        Number.isInteger((args.scores as Record<string, unknown>)[key]),
      )
    )
      throw new Error("HR agent returned an invalid round report.");
    return {
      kind: "end_round",
      report: {
        summary: args.summary,
        scores: args.scores as Record<string, number>,
        strengths: args.strengths.filter(
          (item): item is string => typeof item === "string",
        ),
        concerns: args.concerns.filter(
          (item): item is string => typeof item === "string",
        ),
      },
    };
  }
  if (
    call.name !== "send_message" ||
    typeof args.content !== "string" ||
    !args.content.trim()
  )
    throw new Error("HR agent returned an invalid message.");
  return { kind: "message", content: args.content.trim() };
}

export async function createHrGreeting(context: HrRoundContext) {
  return runHrAgent(
    context,
    `Open the interview now. Greet ${context.interview.candidateName} by name, introduce yourself as Priya, explicitly mention the ${context.interview.targetRole} role, then ask your first resume-grounded HR question.`,
  ).then((result) => {
    if (result.kind !== "message")
      throw new Error(
        "HR agent ended the round before greeting the candidate.",
      );
    return result.content;
  });
}

export function createHrReply(context: HrRoundContext, pacingNote: string) {
  return runHrAgent(
    context,
    `${pacingNote} Respond to the candidate's most recent answer. Use end_round only when the interview objectives are complete, otherwise send one focused follow-up question.`,
  );
}
