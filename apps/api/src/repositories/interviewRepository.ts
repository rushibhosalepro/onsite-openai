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

const rounds: Array<{ type: RoundType; position: number; plannedMinutes: number }> = [
  { type: RoundType.hr, position: 1, plannedMinutes: 8 },
  { type: RoundType.coding, position: 2, plannedMinutes: 12 },
  { type: RoundType.system_design, position: 3, plannedMinutes: 10 },
];
const detail = {
  rounds: { orderBy: { position: "asc" as const } },
  messages: { orderBy: { createdAt: "asc" as const } },
  workspace: true,
};
export type CreateInterviewData = { candidateName: string; targetRole: string; company: string; resume: string; jobDescription: string };
export type HrRoundContext = {
  interview: Pick<Interview, "id" | "candidateName" | "targetRole" | "company" | "resume" | "jobDescription">;
  round: Round;
  messages: Message[];
  workspace: Workspace | null;
};

export const interviewRepository = {
  create(data: CreateInterviewData) { return prisma.interview.create({ data: { ...data, rounds: { create: rounds.map((round, index) => ({ ...round, status: index === 0 ? RoundStatus.active : RoundStatus.pending, startedAt: index === 0 ? new Date() : null })) }, workspace: { create: { editorLanguage: "typescript", editorCode: "", canvasScene: [] } } }, include: detail }); },
  get(id: string) { return prisma.interview.findUnique({ where: { id }, include: detail }); },
  async getActiveRoundContext(interviewId: string): Promise<HrRoundContext | null> {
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
  createMessage(data: { interviewId: string; roundId: string; role: MessageRole; content: string }) {
    return prisma.message.create({ data });
  },
  updateWorkspace(interviewId: string, update: { editorLanguage?: string; editorCode?: string; canvasScene?: unknown[]; lastRun?: unknown }) { const data: Prisma.WorkspaceUpdateInput = {}; if (typeof update.editorLanguage === "string") data.editorLanguage = update.editorLanguage; if (typeof update.editorCode === "string") data.editorCode = update.editorCode; if (Array.isArray(update.canvasScene)) data.canvasScene = update.canvasScene as Prisma.InputJsonValue; if (update.lastRun !== undefined) data.lastRun = update.lastRun as Prisma.InputJsonValue; return prisma.workspace.update({ where: { interviewId }, data }); },
};
