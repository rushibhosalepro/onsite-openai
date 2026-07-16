import OpenAI from "openai";
import { config, requireOpenAiApiKey } from "../config";

const reportSchema = {
  type: "object",
  additionalProperties: false,
  required: ["overallReadiness", "summary", "perRound", "strengths", "gaps", "sevenDayPlan"],
  properties: {
    overallReadiness: { type: "string", enum: ["ready", "almost", "not_yet"] },
    summary: { type: "string" },
    perRound: { type: "array", items: { type: "object", additionalProperties: false, required: ["round", "scores", "evidence"], properties: { round: { type: "string" }, scores: { type: "object", additionalProperties: { type: "integer", minimum: 1, maximum: 5 } }, evidence: { type: "string" } } } },
    strengths: { type: "array", items: { type: "string" } },
    gaps: { type: "array", items: { type: "string" } },
    sevenDayPlan: { type: "array", minItems: 7, maxItems: 7, items: { type: "object", additionalProperties: false, required: ["day", "focus"], properties: { day: { type: "integer", minimum: 1, maximum: 7 }, focus: { type: "string" } } } },
  },
};

export async function createFinalReport(interview: { candidateName: string; targetRole: string; company: string; skippedRounds: string[]; rounds: Array<{ type: string; report: unknown; messages: Array<{ role: string; content: string }> }> }) {
  const client = new OpenAI({ apiKey: requireOpenAiApiKey(), baseURL: "https://openrouter.ai/api/v1" });
  const input = JSON.stringify(interview);
  const response = await client.responses.create({
    model: config.model,
    instructions: "You are Onsite's impartial interview reporter. Score and include perRound entries only for rounds the candidate attended. Never score skippedRounds. Mention skipped rounds clearly in the summary, then assess only attended rounds from their reports and messages. Return the requested JSON report.",
    input,
    text: { format: { type: "json_schema", name: "interview_report", strict: true, schema: reportSchema } },
  });
  if (!response.output_text) throw new Error("Reporter did not return a final report.");
  return JSON.parse(response.output_text) as unknown;
}
