import { Router } from "express";
import { ApiError } from "../lib/http";
import {
  interviewRepository,
  type CreateInterviewData,
} from "../repositories/interviewRepository";
import { runCode } from "../services/codeRunner";
import { orchestrator } from "../services/orchestrator";
import { RoundType } from "../../generated/prisma/client";

export const interviewsRouter = Router();
async function requireInterview(id: string) {
  const interview = await interviewRepository.get(id);
  if (!interview) throw new ApiError(404, "Interview not found");
  return interview;
}
interviewsRouter.post("/", async (request, response) => {
  const body = request.body as Partial<CreateInterviewData>;
  if (
    !body.candidateName ||
    !body.targetRole ||
    !body.company ||
    !body.resume ||
    !body.jobDescription
  )
    throw new ApiError(
      400,
      "Your name, target role, company, resume, and job description are required.",
    );
  if (body.rounds !== undefined) {
    if (!Array.isArray(body.rounds) || !body.rounds.length) throw new ApiError(400, "Select at least one interview round.");
    const order = [RoundType.hr, RoundType.coding, RoundType.system_design];
    const seen = new Set<string>();
    for (const round of body.rounds) {
      if (!round || !order.includes(round.type as RoundType) || !Number.isInteger(round.minutes) || round.minutes < 5 || round.minutes > 90 || seen.has(round.type)) throw new ApiError(400, "Rounds must be unique hr, coding, or system_design entries with 5 to 90 whole minutes.");
      seen.add(round.type);
    }
    body.rounds = [...body.rounds].sort((a, b) => order.indexOf(a.type as RoundType) - order.indexOf(b.type as RoundType));
  }
  response
    .status(201)
    .json(await orchestrator.createInterview(body as CreateInterviewData));
});
interviewsRouter.get("/:id", async (request, response) =>
  response.json(await orchestrator.refreshInterview(request.params.id)),
);
interviewsRouter.post("/:id/advance-round", async (request, response) =>
  response.json(await orchestrator.advanceRound(request.params.id)),
);
interviewsRouter.post("/:id/end", async (request, response) =>
  response.json(await orchestrator.finishInterview(request.params.id)),
);
interviewsRouter.post("/:id/messages", async (request, response) => {
  const content = String(request.body?.content ?? "").trim();
  if (!content) throw new ApiError(400, "A message is required.");
  response.json(
    await orchestrator.handleCandidateMessage(request.params.id, content),
  );
});
interviewsRouter.put("/:id/workspace", async (request, response) => {
  await requireInterview(request.params.id);
  response.json(
    await interviewRepository.updateWorkspace(request.params.id, request.body),
  );
});
interviewsRouter.post("/:id/run", async (request, response) => {
  const interview = await requireInterview(request.params.id);
  const result = await runCode(
    String(request.body?.code ?? interview.workspace?.editorCode ?? ""),
    String(request.body?.language ?? interview.workspace?.editorLanguage ?? "typescript"),
  );
  await interviewRepository.updateWorkspace(interview.id, { lastRun: result });
  response.json(result);
});
interviewsRouter.get("/:id/report", async (request, response) => {
  const interview = await requireInterview(request.params.id);
  if (!interview.finalReport)
    throw new ApiError(
      409,
      "The final report is available after all three rounds complete.",
    );
  response.json(interview.finalReport);
});
