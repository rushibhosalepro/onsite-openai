import OpenAI from "openai";
import type { FunctionTool, ResponseFunctionToolCall } from "openai/resources/responses/responses.js";
import { config, requireOpenAiApiKey } from "../config";
import type { RoundContext } from "../repositories/interviewRepository";
import { buildSystemDesignSkill, SYSTEM_DESIGN_SCORING_DIMENSIONS } from "./skills/systemDesign";

type SystemDesignScore = Record<(typeof SYSTEM_DESIGN_SCORING_DIMENSIONS)[number], number>;
type RoundReport = {
  summary: string;
  scores: SystemDesignScore;
  strengths: string[];
  concerns: string[];
};

export type SystemDesignTurn =
  | { kind: "message"; content: string }
  | { kind: "end_round"; report: RoundReport };

type CanvasElement = Record<string, unknown>;

function textFor(element: CanvasElement) {
  for (const value of [element.text, element.originalText]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function bindingElementId(binding: unknown) {
  if (typeof binding !== "object" || binding === null) return undefined;
  const elementId = (binding as { elementId?: unknown }).elementId;
  return typeof elementId === "string" ? elementId : undefined;
}

export function serializeCanvas(scene: unknown[]) {
  const elements = scene.filter(
    (item): item is CanvasElement =>
      typeof item === "object" && item !== null && !(item as { isDeleted?: boolean }).isDeleted,
  );
  const labels = new Map<string, string>();

  for (const element of elements) {
    const label = textFor(element);
    const id = typeof element.id === "string" ? element.id : undefined;
    const containerId = typeof element.containerId === "string" ? element.containerId : undefined;
    if (label && id) labels.set(id, label);
    if (label && containerId) labels.set(containerId, label);
  }

  const labelFor = (id: string | undefined) => (id ? labels.get(id) : undefined) || "(unlabeled)";
  const shapes = elements
    .filter((element) => element.type !== "arrow" && element.type !== "text")
    .map((element) => `${typeof element.type === "string" ? element.type : "shape"}: ${labelFor(typeof element.id === "string" ? element.id : undefined)}`);
  const arrows = elements
    .filter((element) => element.type === "arrow")
    .map((element) => `${labelFor(bindingElementId(element.startBinding))} -> ${labelFor(bindingElementId(element.endBinding))}`);
  const standaloneText = elements
    .filter((element) => element.type === "text" && typeof element.containerId !== "string")
    .map((element) => `text: ${textFor(element) ?? "(unlabeled)"}`);

  return [...shapes, ...arrows, ...standaloneText].join("\n");
}

const scoreProperties = Object.fromEntries(
  SYSTEM_DESIGN_SCORING_DIMENSIONS.map((dimension) => [dimension, { type: "integer", minimum: 1, maximum: 5 }]),
);

const tools: FunctionTool[] = [
  {
    type: "function",
    name: "send_message",
    description: "Send one Markdown interviewer message using real newlines and no HTML.",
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
    description: "Read the current serialized canvas, including labeled shapes and arrows.",
    strict: true,
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    type: "function",
    name: "end_round",
    description: "End the round with the required System Design report and exactly five scores.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        scores: {
          type: "object",
          properties: scoreProperties,
          required: [...SYSTEM_DESIGN_SCORING_DIMENSIONS],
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

function client() {
  return new OpenAI({ apiKey: requireOpenAiApiKey() });
}

function validScores(value: unknown): value is SystemDesignScore {
  if (typeof value !== "object" || value === null) return false;
  const scores = value as Record<string, unknown>;
  return (
    Object.keys(scores).length === SYSTEM_DESIGN_SCORING_DIMENSIONS.length &&
    SYSTEM_DESIGN_SCORING_DIMENSIONS.every((dimension) => {
      const score = scores[dimension];
      return typeof score === "number" && Number.isInteger(score) && score >= 1 && score <= 5;
    })
  );
}

function referencesCanvasLabel(content: string, canvas: string) {
  const labels = new Set<string>();
  for (const line of canvas.split("\n")) {
    const shapeLabel = line.match(/^[^:]+:\s*(.+)$/)?.[1];
    if (shapeLabel && shapeLabel !== "(unlabeled)") labels.add(shapeLabel);
    for (const endpoint of line.split(" -> ")) {
      const label = endpoint.trim();
      if (label && label !== "(unlabeled)" && !label.includes(":")) labels.add(label);
    }
  }
  return !labels.size || [...labels].some((label) => content.toLocaleLowerCase().includes(label.toLocaleLowerCase()));
}

export async function runSystemDesign(context: RoundContext, instruction: string): Promise<SystemDesignTurn> {
  const canvas = serializeCanvas((context.workspace?.canvasScene ?? []) as unknown[]);
  let response = await client().responses.create({
    model: config.model,
    instructions: buildSystemDesignSkill(context, canvas),
    input: instruction,
    tools,
    tool_choice: "required",
    parallel_tool_calls: false,
  });
  let call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");

  if (call?.name === "read_workspace") {
    response = await client().responses.create({
      model: config.model,
      previous_response_id: response.id,
      input: [{ type: "function_call_output", call_id: call.call_id, output: canvas }],
      tools,
      tool_choice: "required",
      parallel_tool_calls: false,
    });
    call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");
  }

  if (!call) {
    response = await client().responses.create({
      model: config.model,
      instructions: buildSystemDesignSkill(context, canvas),
      input: `${instruction}\nUse send_message now and explicitly reference the serialized canvas when it is non-empty.`,
      tools,
      tool_choice: { type: "function", name: "send_message" },
      parallel_tool_calls: false,
    });
    call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");
  }

  if (!call) throw new Error("System Design agent did not call a tool.");
  let args = JSON.parse(call.arguments) as Record<string, unknown>;
  if (
    call.name === "send_message" &&
    typeof args.content === "string" &&
    canvas &&
    !referencesCanvasLabel(args.content, canvas)
  ) {
    response = await client().responses.create({
      model: config.model,
      instructions: buildSystemDesignSkill(context, canvas),
      input: `${instruction}\nRevise your response using send_message. Explicitly name at least one labeled canvas component or arrow from this exact canvas:\n${canvas}`,
      tools,
      tool_choice: { type: "function", name: "send_message" },
      parallel_tool_calls: false,
    });
    call = response.output.find((item): item is ResponseFunctionToolCall => item.type === "function_call");
    if (!call) throw new Error("System Design agent did not return a canvas-aware message.");
    args = JSON.parse(call.arguments) as Record<string, unknown>;
  }
  if (
    call.name === "end_round" &&
    typeof args.summary === "string" &&
    validScores(args.scores) &&
    Array.isArray(args.strengths) &&
    Array.isArray(args.concerns)
  ) {
    return {
      kind: "end_round",
      report: {
        summary: args.summary,
        scores: args.scores,
        strengths: args.strengths.filter((value): value is string => typeof value === "string"),
        concerns: args.concerns.filter((value): value is string => typeof value === "string"),
      },
    };
  }
  if (call.name === "send_message" && typeof args.content === "string") {
    return { kind: "message", content: args.content };
  }
  throw new Error("System Design agent returned an invalid action.");
}
