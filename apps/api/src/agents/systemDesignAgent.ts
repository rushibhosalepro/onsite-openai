import OpenAI from "openai";
import type { FunctionTool, ResponseFunctionToolCall } from "openai/resources/responses/responses";
import { config, requireOpenAiApiKey } from "../config";
import type { RoundContext } from "../repositories/interviewRepository";
import { buildSystemDesignSkill } from "./skills/systemDesign";

type RoundReport = { summary: string; strengths: string[]; concerns: string[] };
export type SystemDesignTurn = { kind: "message"; content: string } | { kind: "end_round"; report: RoundReport };

export function serializeCanvas(scene: unknown[]) {
  const elements = scene.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !(item as { isDeleted?: boolean }).isDeleted);
  const labels = new Map(elements.map((item) => [String(item.id ?? ""), String(item.text ?? item.originalText ?? item.type ?? "shape")]));
  return elements.map((item) => item.type === "arrow" ? `${labels.get(String(item.startBinding && (item.startBinding as { elementId?: string }).elementId)) ?? "unknown"} -> ${labels.get(String(item.endBinding && (item.endBinding as { elementId?: string }).elementId)) ?? "unknown"}` : `${String(item.type ?? "shape")}: ${String(item.text ?? item.originalText ?? item.id ?? "unlabeled")}`).join("\n");
}

const tools: FunctionTool[] = [
  { type: "function", name: "send_message", description: "Send one Markdown interviewer message.", strict: true, parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"], additionalProperties: false } },
  { type: "function", name: "read_workspace", description: "Read the serialized canvas.", strict: true, parameters: { type: "object", properties: {}, required: [], additionalProperties: false } },
  { type: "function", name: "end_round", description: "End with a structured round report.", strict: true, parameters: { type: "object", properties: { summary: { type: "string" }, strengths: { type: "array", items: { type: "string" } }, concerns: { type: "array", items: { type: "string" } } }, required: ["summary", "strengths", "concerns"], additionalProperties: false } },
];
function client() { return new OpenAI({ apiKey: requireOpenAiApiKey(), baseURL: "https://openrouter.ai/api/v1" }); }
export async function runSystemDesign(context: RoundContext, instruction: string): Promise<SystemDesignTurn> {
  const canvas = serializeCanvas((context.workspace?.canvasScene ?? []) as unknown[]);
  let response = await client().responses.create({ model: config.model, instructions: buildSystemDesignSkill(context, canvas), input: instruction, tools, tool_choice: "required", parallel_tool_calls: false });
  let call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");
  if (call?.name === "read_workspace") response = await client().responses.create({ model: config.model, previous_response_id: response.id, input: [{ type: "function_call_output", call_id: call.call_id, output: canvas }], tools, tool_choice: "required", parallel_tool_calls: false }), call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");
  if (!call) {
    response = await client().responses.create({ model: config.model, instructions: buildSystemDesignSkill(context, canvas), input: `${instruction}\nRespond now with send_message and explicitly reference the canvas text.`, tools, tool_choice: { type: "function", name: "send_message" }, parallel_tool_calls: false });
    call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");
  }
  if (!call) throw new Error("System Design agent did not call a tool.");
  const args = JSON.parse(call.arguments) as Record<string, unknown>;
  if (call.name === "end_round" && typeof args.summary === "string" && Array.isArray(args.strengths) && Array.isArray(args.concerns)) return { kind: "end_round", report: { summary: args.summary, strengths: args.strengths.filter((x): x is string => typeof x === "string"), concerns: args.concerns.filter((x): x is string => typeof x === "string") } };
  if (call.name === "send_message" && typeof args.content === "string") return { kind: "message", content: args.content };
  throw new Error("System Design agent returned an invalid action.");
}
