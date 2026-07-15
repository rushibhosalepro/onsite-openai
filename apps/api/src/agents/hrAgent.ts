import OpenAI from "openai";
import type {
  FunctionTool,
  ResponseFunctionToolCall,
} from "openai/resources/responses/responses";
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
];

function client() {
  return new OpenAI({
    apiKey: requireOpenAiApiKey(),
    baseURL: "https://openrouter.ai/api/v1",
  });
}

async function runHrAgent(context: HrRoundContext, instruction: string) {
  const response = await client().responses.create({
    model: config.model,
    instructions: buildHrSkill(context),
    input: instruction,
    tools: hrTools,
    tool_choice: "required",
    parallel_tool_calls: false,
  });
  const call = response.output.find(
    (item): item is ResponseFunctionToolCall =>
      item.type === "function_call" && item.name === "send_message",
  );
  if (!call) throw new Error("HR agent did not call send_message.");
  const args = JSON.parse(call.arguments) as { content?: unknown };
  if (typeof args.content !== "string" || !args.content.trim())
    throw new Error("HR agent returned an invalid message.");
  return args.content.trim();
}

export function createHrGreeting(context: HrRoundContext) {
  return runHrAgent(
    context,
    `Open the interview now. Greet ${context.interview.candidateName} by name, introduce yourself as Priya, explicitly mention the ${context.interview.targetRole} role, then ask your first resume-grounded HR question.`,
  );
}

export function createHrReply(context: HrRoundContext) {
  return runHrAgent(
    context,
    "Respond to the candidate's most recent answer with one focused follow-up question.",
  );
}
