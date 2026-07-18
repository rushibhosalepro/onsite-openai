import { Router } from "express";
import { ApiError } from "../lib/http";
import {
  interviewRepository,
  type CreateInterviewData,
} from "../repositories/interviewRepository";
import { parseSampleTests, runCode, runSampleTests } from "../services/codeRunner";
import { orchestrator, type VoiceRoundReport } from "../services/orchestrator";
import { RoundType } from "../../generated/prisma/client";
import {
  getVoiceContext,
  issueLiveKitToken,
  markVoiceRoundStarted,
  persistVoiceMessage,
  pushVoiceProblem,
  requireWorkerSecret,
  runVoiceCode,
} from "../services/livekitVoice";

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
  if (body.mode !== undefined && body.mode !== "text" && body.mode !== "voice")
    throw new ApiError(400, "Interview mode must be text or voice.");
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
interviewsRouter.get("/:id", async (request, response) => {
  const voiceRefresh = request.query.voice === "1";
  response.json(
    voiceRefresh
      ? await requireInterview(request.params.id)
      : await orchestrator.refreshInterview(request.params.id),
  );
});
interviewsRouter.post("/:id/advance-round", async (request, response) =>
  response.json(await orchestrator.advanceRound(request.params.id)),
);
interviewsRouter.post("/:id/livekit-token", async (request, response) =>
  response.json(await issueLiveKitToken(request.params.id)),
);
interviewsRouter.get("/:id/voice-context", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  response.json(await getVoiceContext(request.params.id));
});
interviewsRouter.get("/:id/voice-pacing", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  response.json(await orchestrator.getVoicePacing(request.params.id));
});
interviewsRouter.post("/:id/voice-round-started", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  const roundId = request.body?.roundId;
  if (typeof roundId !== "string" || !roundId)
    throw new ApiError(400, "Voice round id is required.");
  response.json(
    await markVoiceRoundStarted({ interviewId: request.params.id, roundId }),
  );
});
interviewsRouter.post("/:id/voice-messages", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  const role = request.body?.role;
  const roundId = typeof request.body?.roundId === "string" ? request.body.roundId : undefined;
  const content = typeof request.body?.content === "string" ? request.body.content : "";
  const occurredAtInput = request.body?.occurredAt;
  const occurredAt =
    typeof occurredAtInput === "string" ? new Date(occurredAtInput) : undefined;
  if (role !== "candidate" && role !== "interviewer")
    throw new ApiError(400, "Voice message role must be candidate or interviewer.");
  if (occurredAt && Number.isNaN(occurredAt.getTime()))
    throw new ApiError(400, "Voice message timestamp must be a valid ISO date.");
  response.status(201).json(
    await persistVoiceMessage({
      interviewId: request.params.id,
      roundId,
      role,
      content,
      occurredAt,
    }),
  );
});
interviewsRouter.post("/:id/voice-problem", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  const body = request.body ?? {};
  if (
    typeof body.roundId !== "string" ||
    typeof body.title !== "string" ||
    typeof body.statement !== "string" ||
    typeof body.language !== "string" ||
    typeof body.starterCode !== "string"
  )
    throw new ApiError(400, "Coding problem fields are required.");
  response.json(
    await pushVoiceProblem({
      interviewId: request.params.id,
      roundId: body.roundId,
      title: body.title,
      statement: body.statement,
      language: body.language,
      starterCode: body.starterCode,
      sampleTests: Array.isArray(body.sampleTests) ? body.sampleTests : undefined,
    }),
  );
});
interviewsRouter.post("/:id/voice-workspace/run", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  if (typeof request.body?.tests !== "string")
    throw new ApiError(400, "Agent test code is required.");
  if (request.body?.code !== undefined && typeof request.body.code !== "string")
    throw new ApiError(400, "Candidate code must be a string.");
  if (request.body?.language !== undefined && typeof request.body.language !== "string")
    throw new ApiError(400, "Candidate language must be a string.");
  response.json(
    await runVoiceCode({
      interviewId: request.params.id,
      tests: request.body.tests,
      code: request.body.code,
      language: request.body.language,
    }),
  );
});
interviewsRouter.post("/:id/advance-voice-round", async (request, response) => {
  requireWorkerSecret(request.header("x-onsite-agent-secret"));
  const result = await orchestrator.advanceVoiceRound(
      request.params.id,
      request.body?.report as VoiceRoundReport,
    );
  response.json(result.completed ? result : { ...result, next: await getVoiceContext(request.params.id) });
});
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
    await interviewRepository.updateWorkspace(request.params.id, request.body, {
      candidateActivity:
        typeof request.body?.editorCode === "string" ||
        Array.isArray(request.body?.canvasScene),
    }),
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
interviewsRouter.post("/:id/run-tests", async (request, response) => {
  const interview = await requireInterview(request.params.id);
  const tests = parseSampleTests(interview.workspace?.sampleTests);
  if (!tests.length)
    throw new ApiError(409, "No sample test cases are available for this problem.");
  const code = String(request.body?.code ?? interview.workspace?.editorCode ?? "");
  if (!code.trim()) throw new ApiError(400, "Write some code before running the test cases.");
  const results = await runSampleTests(
    code,
    String(request.body?.language ?? interview.workspace?.editorLanguage ?? "typescript"),
    tests,
  );
  response.json({ results });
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
