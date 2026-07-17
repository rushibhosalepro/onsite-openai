import {
  MessageRole,
  RoundStatus,
  RoundType,
  type Interview,
  type Message,
  type Prisma,
  type Round,
  type Workspace,
} from "../../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { normalizeCodeContent, normalizeInterviewContent } from "../lib/content";

const defaultRounds = [{ type: RoundType.hr, minutes: 8 }, { type: RoundType.coding, minutes: 12 }, { type: RoundType.system_design, minutes: 10 }];
const detail = {
  rounds: { orderBy: { position: "asc" as const } },
  messages: { orderBy: { createdAt: "asc" as const } },
  workspace: true,
};
export type CreateInterviewData = {
  candidateName: string;
  targetRole: string;
  company: string;
  resume: string;
  jobDescription: string;
  rounds?: Array<{ type: RoundType; minutes: number }>;
  mode?: "text" | "voice";
};
export type RoundContext = {
  interview: Pick<Interview, "id" | "candidateName" | "targetRole" | "company" | "resume" | "jobDescription">;
  round: Round;
  messages: Message[];
  workspace: Workspace | null;
};
export type HrRoundContext = RoundContext;

export const interviewRepository = {
  create(data: CreateInterviewData) {
    const { rounds: requestedRounds, mode, ...interview } = data;
    const plan = requestedRounds ?? defaultRounds;
    return prisma.interview.create({ data: { ...interview, rounds: { create: plan.map((round, index) => ({ type: round.type, position: index + 1, plannedMinutes: round.minutes, status: index === 0 ? RoundStatus.active : RoundStatus.pending, startedAt: index === 0 && mode !== "voice" ? new Date() : null })) }, workspace: { create: { editorLanguage: "typescript", editorCode: "", canvasScene: [] } } }, include: detail });
  },
  get(id: string) { return prisma.interview.findUnique({ where: { id }, include: detail }); },
  getForReport(id: string) { return prisma.interview.findUnique({ where: { id }, include: { rounds: { orderBy: { position: "asc" }, include: { messages: { orderBy: { createdAt: "asc" } } } } } }); },
  saveFinalReport(id: string, finalReport: unknown) { return prisma.interview.update({ where: { id }, data: { status: "completed", finalReport: finalReport as Prisma.InputJsonValue } }); },
  completeInterviewWithFinalReport(input: {
    interviewId: string;
    activeRoundId?: string;
    activeRoundReport?: unknown;
    finalReport: unknown;
  }) {
    return prisma.$transaction(async (tx) => {
      if (input.activeRoundId) {
        const active = await tx.round.findFirst({
          where: {
            id: input.activeRoundId,
            interviewId: input.interviewId,
            status: RoundStatus.active,
          },
        });
        if (active) {
          await tx.round.update({
            where: { id: active.id },
            data: {
              status: RoundStatus.completed,
              endedAt: new Date(),
              report: input.activeRoundReport as Prisma.InputJsonValue,
            },
          });
        }
      }
      return tx.interview.update({
        where: { id: input.interviewId },
        data: { status: "completed", finalReport: input.finalReport as Prisma.InputJsonValue },
      });
    });
  },
  async getActiveRoundContext(interviewId: string): Promise<RoundContext | null> {
    const interview = await prisma.interview.findUnique({
      where: { id: interviewId },
      select: {
        id: true,
        candidateName: true,
        targetRole: true,
        company: true,
        resume: true,
        jobDescription: true,
        workspace: true,
        rounds: {
          where: { status: RoundStatus.active },
          take: 1,
          include: { messages: { orderBy: { createdAt: "asc" } } },
        },
      },
    });
    const round = interview?.rounds[0];
    if (!interview || !round) return null;
    const { rounds: _, workspace, ...candidate } = interview;
    return { interview: candidate, round, messages: round.messages, workspace };
  },
  createMessage(data: {
    interviewId: string;
    roundId: string;
    role: MessageRole;
    content: string;
    createdAt?: Date;
  }) {
    const { content, createdAt, ...message } = data;
    return prisma.message.create({
      data: {
        ...message,
        content: normalizeInterviewContent(content),
        ...(createdAt ? { createdAt } : {}),
      },
    });
  },
  async createVoiceMessageOnce(data: {
    interviewId: string;
    roundId: string;
    role: MessageRole;
    content: string;
    createdAt?: Date;
    dedupeWindowMs: number;
  }) {
    const normalizedContent = normalizeInterviewContent(data.content);
    const createdAt = data.createdAt ?? new Date();
    const windowStart = new Date(createdAt.getTime() - data.dedupeWindowMs);
    const windowEnd = new Date(createdAt.getTime() + data.dedupeWindowMs);
    const existing = await prisma.message.findFirst({
      where: {
        interviewId: data.interviewId,
        roundId: data.roundId,
        role: data.role,
        content: normalizedContent,
        createdAt: { gte: windowStart, lte: windowEnd },
      },
      orderBy: { createdAt: "asc" },
    });
    if (existing) return existing;
    return prisma.message.create({
      data: {
        interviewId: data.interviewId,
        roundId: data.roundId,
        role: data.role,
        content: normalizedContent,
        createdAt,
      },
    });
  },
  async completeRoundAndActivateNext(input: {
    interviewId: string;
    roundId: string;
    report: unknown;
    briefing: string;
    deferNextRoundStart?: boolean;
  }) {
    return prisma.$transaction(async (tx) => {
      const current = await tx.round.findUnique({ where: { id: input.roundId } });
      if (!current || current.interviewId !== input.interviewId || current.status !== RoundStatus.active) return null;
      const next = await tx.round.findFirst({
        where: { interviewId: input.interviewId, position: current.position + 1, status: RoundStatus.pending },
      });
      await tx.round.update({
        where: { id: current.id },
        data: { status: RoundStatus.completed, endedAt: new Date(), report: input.report as Prisma.InputJsonValue },
      });
      if (!next) {
        return { nextRound: null };
      }
      const nextRound = await tx.round.update({
        where: { id: next.id },
        data: { status: RoundStatus.active, startedAt: input.deferNextRoundStart ? null : new Date(), briefing: input.briefing },
      });
      return { nextRound };
    });
  },
  async markVoiceRoundStarted(input: { interviewId: string; roundId: string }) {
    await prisma.round.updateMany({
      where: {
        id: input.roundId,
        interviewId: input.interviewId,
        status: RoundStatus.active,
        startedAt: null,
      },
      data: { startedAt: new Date() },
    });
    return prisma.round.findFirst({
      where: {
        id: input.roundId,
        interviewId: input.interviewId,
        status: RoundStatus.active,
      },
    });
  },
  updateWorkspace(interviewId: string, update: {
    editorLanguage?: string;
    editorCode?: string;
    problemTitle?: string | null;
    problemStatement?: string | null;
    canvasScene?: unknown[];
    sampleTests?: unknown[];
    lastRun?: unknown;
  }, options?: { candidateActivity?: boolean }) {
    const data: Prisma.WorkspaceUpdateInput = {};
    if (typeof update.editorLanguage === "string") data.editorLanguage = update.editorLanguage;
    if (typeof update.editorCode === "string") data.editorCode = normalizeCodeContent(update.editorCode);
    if (update.problemTitle !== undefined)
      data.problemTitle =
        typeof update.problemTitle === "string"
          ? normalizeInterviewContent(update.problemTitle)
          : null;
    if (update.problemStatement !== undefined)
      data.problemStatement =
        typeof update.problemStatement === "string"
          ? normalizeInterviewContent(update.problemStatement)
          : null;
    if (Array.isArray(update.canvasScene)) data.canvasScene = update.canvasScene as Prisma.InputJsonValue;
    if (Array.isArray(update.sampleTests)) data.sampleTests = update.sampleTests as Prisma.InputJsonValue;
    if (update.lastRun !== undefined) data.lastRun = update.lastRun as Prisma.InputJsonValue;
    if (options?.candidateActivity) data.lastCandidateActivityAt = new Date();
    return prisma.workspace.update({ where: { interviewId }, data });
  },
};
