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

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

type Box = { x: number; y: number; w: number; h: number };

function boxOf(element: CanvasElement): Box | undefined {
  const x = num(element.x);
  const y = num(element.y);
  if (x === undefined || y === undefined) return undefined;
  return { x, y, w: num(element.width) ?? 0, h: num(element.height) ?? 0 };
}

function centerOf(box: Box) {
  return { cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
}

function contains(outer: Box, inner: Box) {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.w >= inner.x + inner.w &&
    outer.y + outer.h >= inner.y + inner.h &&
    outer.w * outer.h > inner.w * inner.h
  );
}

// Resolve an arrow endpoint to a shape: prefer Excalidraw's own binding, then
// fall back to the shape whose center is nearest the endpoint coordinate.
function arrowPoint(element: CanvasElement, box: Box, end: "start" | "end") {
  const points = Array.isArray(element.points) ? (element.points as unknown[]) : [];
  const pair = end === "start" ? points[0] : points[points.length - 1];
  if (Array.isArray(pair)) {
    const dx = num(pair[0]);
    const dy = num(pair[1]);
    if (dx !== undefined && dy !== undefined) return { x: box.x + dx, y: box.y + dy };
  }
  const c = centerOf(box);
  return { x: c.cx, y: c.cy };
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

  const shapeElements = elements.filter(
    (element) => element.type !== "arrow" && element.type !== "line" && element.type !== "text",
  );
  const boxes = new Map<string, Box>();
  for (const element of shapeElements) {
    const id = typeof element.id === "string" ? element.id : undefined;
    const box = boxOf(element);
    if (id && box) boxes.set(id, box);
  }

  // Overall bounds so positions are described relative to the whole diagram.
  const allBoxes = [...boxes.values()];
  const minX = Math.min(...allBoxes.map((b) => b.x));
  const minY = Math.min(...allBoxes.map((b) => b.y));
  const maxX = Math.max(...allBoxes.map((b) => b.x + b.w));
  const maxY = Math.max(...allBoxes.map((b) => b.y + b.h));
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  const cols = ["left", "center", "right"];
  const rows = ["top", "middle", "bottom"];
  const positionOf = (box: Box) => {
    if (allBoxes.length <= 1) return "center";
    const { cx, cy } = centerOf(box);
    const col = cols[Math.min(2, Math.floor(((cx - minX) / spanX) * 3))];
    const row = rows[Math.min(2, Math.floor(((cy - minY) / spanY) * 3))];
    return row === "middle" && col === "center" ? "center" : `${row}-${col}`;
  };
  const areas = allBoxes.map((b) => b.w * b.h).sort((a, b) => a - b);
  const small = areas[Math.floor(areas.length / 3)] ?? 0;
  const large = areas[Math.floor((areas.length * 2) / 3)] ?? Infinity;
  const sizeOf = (box: Box) => {
    if (allBoxes.length <= 1) return undefined;
    const area = box.w * box.h;
    if (area <= small) return "small";
    if (area >= large) return "large";
    return "medium";
  };

  // Stable index per shape so unlabeled boxes are still referenceable.
  const index = new Map<string, number>();
  shapeElements.forEach((element, i) => {
    const id = typeof element.id === "string" ? element.id : undefined;
    if (id) index.set(id, i + 1);
  });
  const refFor = (id: string | undefined) => {
    if (!id) return "an unknown shape";
    const label = labels.get(id);
    const n = index.get(id);
    const tag = n ? `C${n}` : "C?";
    return label ? `${tag} "${label}"` : `${tag} (no label)`;
  };

  let unlabeled = 0;
  const componentLines = shapeElements.map((element) => {
    const id = typeof element.id === "string" ? element.id : undefined;
    const box = id ? boxes.get(id) : undefined;
    const type = typeof element.type === "string" ? element.type : "shape";
    const label = id ? labels.get(id) : undefined;
    if (!label) unlabeled += 1;
    const parts = [type];
    if (box) {
      const size = sizeOf(box);
      parts.push(`${positionOf(box)}${size ? `, ${size}` : ""}`);
      // Tightest containing shape, if any, to express boundaries and groupings.
      let parentId: string | undefined;
      let parentArea = Infinity;
      for (const [otherId, otherBox] of boxes) {
        if (otherId === id) continue;
        if (contains(otherBox, box) && otherBox.w * otherBox.h < parentArea) {
          parentArea = otherBox.w * otherBox.h;
          parentId = otherId;
        }
      }
      if (parentId) parts.push(`inside ${refFor(parentId)}`);
    }
    return `- ${refFor(id)} [${type === "shape" ? "shape" : type}] ${parts.slice(1).join("; ")}`.trimEnd();
  });

  const nearestShape = (point: { x: number; y: number }) => {
    let bestId: string | undefined;
    let bestDist = Infinity;
    for (const [id, box] of boxes) {
      const { cx, cy } = centerOf(box);
      const dist = (cx - point.x) ** 2 + (cy - point.y) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }
    return bestId;
  };
  const arrowLines = elements
    .filter((element) => element.type === "arrow" || element.type === "line")
    .map((element) => {
      const box = boxOf(element);
      let startId = bindingElementId(element.startBinding);
      let endId = bindingElementId(element.endBinding);
      if (box) {
        if (!startId) startId = nearestShape(arrowPoint(element, box, "start"));
        if (!endId) endId = nearestShape(arrowPoint(element, box, "end"));
      }
      const label = textFor(element);
      const via = label ? ` (labeled "${label}")` : "";
      return `- ${refFor(startId)} -> ${refFor(endId)}${via}`;
    });

  const standaloneText = elements
    .filter((element) => element.type === "text" && typeof element.containerId !== "string")
    .map((element) => `- note: "${textFor(element) ?? ""}"`)
    .filter((line) => line !== '- note: ""');

  if (!componentLines.length && !arrowLines.length && !standaloneText.length) return "";

  const sections: string[] = [];
  if (componentLines.length) sections.push(`Components (${componentLines.length}):\n${componentLines.join("\n")}`);
  if (arrowLines.length) sections.push(`Connections (${arrowLines.length}):\n${arrowLines.join("\n")}`);
  if (standaloneText.length) sections.push(`Notes:\n${standaloneText.join("\n")}`);
  if (unlabeled > 0) {
    sections.push(
      `${unlabeled} component${unlabeled === 1 ? " is" : "s are"} unlabeled. Ask the candidate what ${unlabeled === 1 ? "it represents" : "they represent"} instead of guessing.`,
    );
  }
  return sections.join("\n\n");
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
  // The serialized canvas wraps every human label in double quotes, e.g. C1 "API Gateway".
  const labels = new Set<string>();
  for (const match of canvas.matchAll(/"([^"]+)"/g)) {
    const label = match[1]?.trim();
    if (label) labels.add(label);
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
