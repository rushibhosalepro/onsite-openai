-- CreateEnum
CREATE TYPE "InterviewStatus" AS ENUM ('active', 'completed');

-- CreateEnum
CREATE TYPE "RoundType" AS ENUM ('hr', 'coding', 'system_design');

-- CreateEnum
CREATE TYPE "RoundStatus" AS ENUM ('pending', 'active', 'completed');

-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('interviewer', 'candidate');

-- CreateTable
CREATE TABLE "Interview" (
    "id" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "targetRole" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "resume" TEXT NOT NULL,
    "jobDescription" TEXT NOT NULL,
    "status" "InterviewStatus" NOT NULL DEFAULT 'active',
    "researchBrief" TEXT,
    "finalReport" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Interview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Round" (
    "id" TEXT NOT NULL,
    "interviewId" TEXT NOT NULL,
    "type" "RoundType" NOT NULL,
    "position" INTEGER NOT NULL,
    "plannedMinutes" INTEGER NOT NULL,
    "status" "RoundStatus" NOT NULL DEFAULT 'pending',
    "briefing" TEXT,
    "report" JSONB,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Round_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "interviewId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "role" "MessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Workspace" (
    "interviewId" TEXT NOT NULL,
    "editorLanguage" TEXT NOT NULL DEFAULT 'typescript',
    "editorCode" TEXT NOT NULL DEFAULT '',
    "canvasScene" JSONB NOT NULL DEFAULT '[]',
    "lastRun" JSONB,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("interviewId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Round_interviewId_position_key" ON "Round"("interviewId", "position");

-- CreateIndex
CREATE INDEX "Message_roundId_createdAt_idx" ON "Message"("roundId", "createdAt");

-- AddForeignKey
ALTER TABLE "Round" ADD CONSTRAINT "Round_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE CASCADE ON UPDATE CASCADE;
