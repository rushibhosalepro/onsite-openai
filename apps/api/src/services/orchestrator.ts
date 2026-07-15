import { RoundType } from "../../generated/prisma/client";
import { createHrGreeting, createHrReply } from "../agents/hrAgent";
import { requireOpenAiApiKey } from "../config";
import { ApiError } from "../lib/http";
import {
  interviewRepository,
  type CreateInterviewData,
} from "../repositories/interviewRepository";

export const orchestrator = {
  async createInterview(data: CreateInterviewData) {
    requireOpenAiApiKey();
    const interview = await interviewRepository.create(data);
    const context = await interviewRepository.getActiveRoundContext(
      interview.id,
    );
    if (!context || context.round.type !== RoundType.hr)
      throw new ApiError(500, "Unable to initialize the HR round.");
    const greeting = await createHrGreeting(context);
    await interviewRepository.createMessage({
      interviewId: interview.id,
      roundId: context.round.id,
      role: "interviewer",
      content: greeting,
    });
    return interviewRepository.get(interview.id);
  },

  async handleCandidateMessage(interviewId: string, content: string) {
    const initialContext =
      await interviewRepository.getActiveRoundContext(interviewId);
    if (!initialContext)
      throw new ApiError(
        404,
        "Interview not found or no active round is available.",
      );
    if (initialContext.round.type !== RoundType.hr)
      throw new ApiError(409, "Only the HR round is available in this build.");
    await interviewRepository.createMessage({
      interviewId,
      roundId: initialContext.round.id,
      role: "candidate",
      content,
    });
    const context =
      await interviewRepository.getActiveRoundContext(interviewId);
    if (!context)
      throw new ApiError(500, "Unable to reload the HR round context.");
    const reply = await createHrReply(context);
    await interviewRepository.createMessage({
      interviewId,
      roundId: context.round.id,
      role: "interviewer",
      content: reply,
    });
    const updated =
      await interviewRepository.getActiveRoundContext(interviewId);
    if (!updated)
      throw new ApiError(500, "Unable to reload the updated HR round.");
    return { messages: updated.messages, workspace: updated.workspace };
  },
};
