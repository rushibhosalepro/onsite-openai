import { RoundType } from "../../generated/prisma/client";
import { createCodingReply, createCodingStart, summarizeCodingRun } from "../agents/codingAgent";
import { createHrGreeting, createHrReply, type AgentEndRound } from "../agents/hrAgent";
import { requireOpenAiApiKey } from "../config";
import { ApiError } from "../lib/http";
import { interviewRepository, type CreateInterviewData, type RoundContext } from "../repositories/interviewRepository";
import { runCode } from "./codeRunner";
import { createFinalReport } from "./reporter";
import { runSystemDesign } from "../agents/systemDesignAgent";

function elapsedMinutes(context: RoundContext) {
  if (!context.round.startedAt) return 0;
  return (Date.now() - context.round.startedAt.getTime()) / 60_000;
}

function hardCapMinutes(context: RoundContext) {
  return (
    context.round.plannedMinutes +
    Math.max(2, context.round.plannedMinutes * 0.4)
  );
}

function roundPacing(context: RoundContext) {
  const elapsed = elapsedMinutes(context);
  return {
    elapsed,
    plannedMinutes: context.round.plannedMinutes,
    mayEnd: elapsed >= context.round.plannedMinutes / 2,
    shouldWrap: elapsed >= context.round.plannedMinutes,
    mustEnd: elapsed >= hardCapMinutes(context),
  };
}

function pacingNote(context: RoundContext) {
  const elapsed = elapsedMinutes(context);
  if (elapsed >= context.round.plannedMinutes) return "The planned time has elapsed. Wrap up if objectives are complete.";
  return elapsed < context.round.plannedMinutes / 2
    ? "You are still in the first half of this round. Do not end the round yet."
    : "You may end the round if the core objectives are complete.";
}

function timeoutScores(roundType: RoundType): Record<string, number> {
  if (roundType === RoundType.coding) {
    return { problem_solving: 1, correctness: 1, code_quality: 1, complexity_analysis: 1, communication: 1 };
  }
  if (roundType === RoundType.system_design) {
    return { requirements_gathering: 1, architecture: 1, scalability_and_data: 1, tradeoff_reasoning: 1, communication: 1 };
  }
  return { communication: 1, motivation_and_fit: 1, behavioral_evidence: 1, self_awareness: 1 };
}

const scoringDimensionsByRound: Record<RoundType, string[]> = {
  hr: ["communication", "motivation_and_fit", "behavioral_evidence", "self_awareness"],
  coding: ["problem_solving", "correctness", "code_quality", "complexity_analysis", "communication"],
  system_design: ["requirements_gathering", "architecture", "scalability_and_data", "tradeoff_reasoning", "communication"],
};

export type VoiceRoundReport = {
  summary: string;
  scores: Record<string, number>;
  strengths: string[];
  concerns: string[];
};

function validVoiceRoundReport(roundType: RoundType, report: unknown): report is VoiceRoundReport {
  if (!report || typeof report !== "object") return false;
  const value = report as Record<string, unknown>;
  if (
    typeof value.summary !== "string" ||
    !Array.isArray(value.strengths) ||
    !Array.isArray(value.concerns) ||
    !value.scores ||
    typeof value.scores !== "object"
  )
    return false;
  const expected = scoringDimensionsByRound[roundType];
  const scores = value.scores as Record<string, unknown>;
  return (
    Object.keys(scores).length === expected.length &&
    expected.every(
      (dimension) =>
        Number.isInteger(scores[dimension]) &&
        Number(scores[dimension]) >= 1 &&
        Number(scores[dimension]) <= 5,
    )
  );
}

function voiceHandoffBriefing(roundType: RoundType, report: VoiceRoundReport) {
  return `${roundType} handoff: ${report.summary} Strengths: ${report.strengths.join(", ") || "not recorded"}. Areas to probe: ${report.concerns.join(", ") || "not recorded"}.`;
}

async function startCodingRound(interviewId: string, codingContext: RoundContext) {
  const start = await createCodingStart(codingContext);
  await interviewRepository.updateWorkspace(interviewId, {
    problemTitle: start.problem.title,
    problemStatement: start.problem.statement,
    editorLanguage: start.problem.language,
    editorCode: start.problem.starterCode,
    sampleTests: start.problem.sampleTests,
  });
  await interviewRepository.createMessage({ interviewId, roundId: codingContext.round.id, role: "interviewer", content: start.message });
}
async function startSystemDesignRound(interviewId: string, context: RoundContext) {
  const result = await runSystemDesign(context, `Greet ${context.interview.candidateName} as Dana, state this is the System Design round, then pose one system design problem grounded in their resume or job description. Use send_message.`);
  if (result.kind !== "message") throw new ApiError(500, "System Design agent ended before greeting the candidate.");
  await interviewRepository.createMessage({ interviewId, roundId: context.round.id, role: "interviewer", content: result.content });
}

async function activateCoding(interviewId: string, hrContext: RoundContext, report: AgentEndRound["report"]) {
  const briefing = `HR handoff: ${report.summary} Strengths: ${report.strengths.join(", ") || "not recorded"}. Areas to probe: ${report.concerns.join(", ") || "not recorded"}.`;
  const transition = await interviewRepository.completeRoundAndActivateNext({ interviewId, roundId: hrContext.round.id, report, briefing });
  if (!transition?.nextRound || transition.nextRound.type !== RoundType.coding) throw new ApiError(500, "Unable to activate the Coding round.");
  const codingContext = await interviewRepository.getActiveRoundContext(interviewId);
  if (!codingContext) throw new ApiError(500, "Unable to load the Coding round.");
  await startCodingRound(interviewId, codingContext);
}
async function activateSystemDesign(interviewId: string, codingContext: RoundContext, report: { summary: string; strengths: string[]; concerns: string[] }) {
  const transition = await interviewRepository.completeRoundAndActivateNext({ interviewId, roundId: codingContext.round.id, report, briefing: `Coding handoff: ${report.summary}` });
  if (!transition?.nextRound || transition.nextRound.type !== RoundType.system_design) throw new ApiError(500, "Unable to activate the System Design round.");
  await interviewRepository.updateWorkspace(interviewId, { canvasScene: [] });
  const context = await interviewRepository.getActiveRoundContext(interviewId);
  if (!context) throw new ApiError(500, "Unable to load the System Design round.");
  await startSystemDesignRound(interviewId, context);
}

async function forceTransitionIfTimedOut(interviewId: string) {
  const context = await interviewRepository.getActiveRoundContext(interviewId);
  if (!context) return false;
  if (!roundPacing(context).mustEnd) return false;
  const report = {
    summary: `The ${context.round.type} round reached its hard time cap before the interviewer requested completion.`,
    scores: timeoutScores(context.round.type),
    strengths: [],
    concerns: [],
  };
  if (context.round.type === RoundType.hr) {
    const next = await interviewRepository.get(interviewId).then((interview) => interview?.rounds.find((round) => round.position === context.round.position + 1));
    if (next?.type === RoundType.coding) await activateCoding(interviewId, context, report);
    else await interviewRepository.completeRoundAndActivateNext({ interviewId, roundId: context.round.id, report, briefing: report.summary });
  } else if (context.round.type === RoundType.coding) {
    const next = await interviewRepository.get(interviewId).then((interview) => interview?.rounds.find((round) => round.position === context.round.position + 1));
    if (next?.type === RoundType.system_design) await activateSystemDesign(interviewId, context, report);
    else {
      const transition = await interviewRepository.completeRoundAndActivateNext({ interviewId, roundId: context.round.id, report, briefing: report.summary });
      if (!transition?.nextRound) await orchestrator.finishInterview(interviewId);
    }
  } else {
    const transition = await interviewRepository.completeRoundAndActivateNext({ interviewId, roundId: context.round.id, report, briefing: report.summary });
    if (!transition?.nextRound) await orchestrator.finishInterview(interviewId);
  }
  return true;
}

export const orchestrator = {
  async finishInterview(interviewId: string, activeRoundReport?: unknown) {
    const activeContext = await interviewRepository.getActiveRoundContext(interviewId);
    const reportForActiveRound = activeRoundReport ?? (activeContext
      ? {
          summary: `The ${activeContext.round.type} round was ended by the candidate.`,
          strengths: [],
          concerns: [],
        }
      : undefined);
    const interview = await interviewRepository.getForReport(interviewId);
    if (!interview) throw new ApiError(404, "Interview not found");
    const roundsForReport = interview.rounds.filter(
      (round) =>
        round.status === "completed" || round.id === activeContext?.round.id,
    );
    const attendedRounds = roundsForReport.filter((round) =>
      round.messages.some((message) => message.role === "candidate"),
    );
    const report = await createFinalReport({
      candidateName: interview.candidateName,
      targetRole: interview.targetRole,
      company: interview.company,
      skippedRounds: roundsForReport
        .filter((round) => !attendedRounds.includes(round))
        .map((round) => round.type),
      rounds: attendedRounds.map((round) => ({
        type: round.type,
        report:
          round.id === activeContext?.round.id
            ? reportForActiveRound
            : round.report ?? {
                summary: "No structured round report was available.",
                strengths: [],
                concerns: [],
              },
        messages: round.messages,
      })),
    });
    await interviewRepository.completeInterviewWithFinalReport({
      interviewId,
      activeRoundId: activeContext?.round.id,
      activeRoundReport: reportForActiveRound,
      finalReport: report,
    });
    return report;
  },
  async createInterview(data: CreateInterviewData) {
    requireOpenAiApiKey();
    const interview = await interviewRepository.create(data);
    const context = await interviewRepository.getActiveRoundContext(interview.id);
    if (!context) throw new ApiError(500, "Unable to initialize an active interview round.");
    if (data.mode === "voice") return interviewRepository.get(interview.id);
    if (context.round.type === RoundType.hr) {
      const greeting = await createHrGreeting(context);
      await interviewRepository.createMessage({ interviewId: interview.id, roundId: context.round.id, role: "interviewer", content: greeting });
    } else if (context.round.type === RoundType.coding) {
      await startCodingRound(interview.id, context);
    } else {
      await startSystemDesignRound(interview.id, context);
    }
    return interviewRepository.get(interview.id);
  },

  async refreshInterview(interviewId: string) {
    await forceTransitionIfTimedOut(interviewId);
    const interview = await interviewRepository.get(interviewId);
    if (!interview) throw new ApiError(404, "Interview not found");
    return interview;
  },

  async getVoicePacing(interviewId: string) {
    const context = await interviewRepository.getActiveRoundContext(interviewId);
    if (!context)
      throw new ApiError(
        409,
        "Voice pacing is available while an interview round is active.",
      );
    return roundPacing(context);
  },

  async advanceRound(interviewId: string) {
    const context = await interviewRepository.getActiveRoundContext(interviewId);
    if (!context) throw new ApiError(404, "Interview not found or no active round is available.");
    const report = {
      summary: `The ${context.round.type} round was force-ended through the development advance endpoint.`,
      scores: timeoutScores(context.round.type),
      strengths: [],
      concerns: [],
    };
    if (context.round.type === RoundType.hr) await activateCoding(interviewId, context, report);
    else if (context.round.type === RoundType.coding) await activateSystemDesign(interviewId, context, report);
    else await orchestrator.finishInterview(interviewId);
    const interview = await interviewRepository.get(interviewId);
    if (!interview) throw new ApiError(500, "Unable to reload the interview after advancing the round.");
    return interview;
  },

  async advanceVoiceRound(interviewId: string, report: unknown) {
    const context = await interviewRepository.getActiveRoundContext(interviewId);
    if (!context) throw new ApiError(404, "Interview not found or no active round is available.");
    if (!validVoiceRoundReport(context.round.type, report))
      throw new ApiError(400, "Voice end_round requires a complete, valid structured round report.");
    if (elapsedMinutes(context) < context.round.plannedMinutes / 2)
      throw new ApiError(409, "The server has denied end_round because the first half of this round is not complete.");

    const transition = await interviewRepository.completeRoundAndActivateNext({
      interviewId,
      roundId: context.round.id,
      report,
      briefing: voiceHandoffBriefing(context.round.type, report),
      deferNextRoundStart: true,
    });
    if (!transition) throw new ApiError(409, "The active round changed before the voice transition completed.");
    if (!transition.nextRound) {
      await orchestrator.finishInterview(interviewId);
      return { completed: true as const };
    }

    if (transition.nextRound.type === RoundType.system_design) {
      await interviewRepository.updateWorkspace(interviewId, { canvasScene: [] });
    }

    const nextContext = await interviewRepository.getActiveRoundContext(interviewId);
    if (!nextContext) throw new ApiError(500, "Unable to load the next voice interview round.");
    if (
      nextContext.round.id !== transition.nextRound.id ||
      nextContext.round.status !== "active"
    )
      throw new ApiError(500, "Voice round transition did not activate the expected next round.");
    return { completed: false as const };
  },

  async handleCandidateMessage(interviewId: string, content: string) {
    await forceTransitionIfTimedOut(interviewId);
    const initialContext = await interviewRepository.getActiveRoundContext(interviewId);
    if (!initialContext) throw new ApiError(404, "Interview not found or no active round is available.");
    await interviewRepository.createMessage({ interviewId, roundId: initialContext.round.id, role: "candidate", content });
    const context = await interviewRepository.getActiveRoundContext(interviewId);
    if (!context) throw new ApiError(500, "Unable to reload the active round.");

    if (context.round.type === RoundType.hr) {
      const result = await createHrReply(context, pacingNote(context));
      if (result.kind === "end_round") {
        if (elapsedMinutes(context) < context.round.plannedMinutes / 2) {
          const retry = await createHrReply(context, "The server has denied end_round because the first half of the round is not complete. Continue with one focused follow-up question using send_message.");
          if (retry.kind !== "message") throw new ApiError(502, "HR agent attempted to end the round before the minimum duration.");
          await interviewRepository.createMessage({ interviewId, roundId: context.round.id, role: "interviewer", content: retry.content });
        } else {
          await activateCoding(interviewId, context, result.report);
        }
      } else {
        await interviewRepository.createMessage({ interviewId, roundId: context.round.id, role: "interviewer", content: result.content });
      }
    } else if (context.round.type === RoundType.coding) {
      const result = await createCodingReply(context);
      if (result.problem && !context.workspace?.problemStatement) {
        await interviewRepository.updateWorkspace(interviewId, {
          problemTitle: result.problem.title,
          problemStatement: result.problem.statement,
          editorLanguage: result.problem.language,
          editorCode: result.problem.starterCode,
          sampleTests: result.problem.sampleTests,
        });
      }
      if (result.message) {
        await interviewRepository.createMessage({ interviewId, roundId: context.round.id, role: "interviewer", content: result.message });
      } else if (result.runRequest) {
        const candidateCode = context.workspace?.editorCode ?? result.runRequest.code;
        const resultFromSandbox = await runCode(`${candidateCode}\n\n${result.runRequest.tests}`, result.runRequest.language);
        await interviewRepository.updateWorkspace(interviewId, { lastRun: resultFromSandbox });
        const explanation = await summarizeCodingRun(context, resultFromSandbox);
        await interviewRepository.createMessage({ interviewId, roundId: context.round.id, role: "interviewer", content: explanation });
      } else if (result.endReport) {
        await activateSystemDesign(interviewId, context, result.endReport);
      }
    } else {
      const result = await runSystemDesign(context, "Respond to the candidate's latest message. Use the serialized canvas to ask a focused follow-up, or end_round when the objectives are complete.");
      if (result.kind === "message") await interviewRepository.createMessage({ interviewId, roundId: context.round.id, role: "interviewer", content: result.content });
      else await orchestrator.finishInterview(interviewId, result.report);
    }
    const updated = await interviewRepository.get(interviewId);
    if (!updated) throw new ApiError(500, "Unable to reload the interview.");
    return { messages: updated.messages, workspace: updated.workspace, rounds: updated.rounds };
  },
};
