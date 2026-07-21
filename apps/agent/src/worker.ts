import "dotenv/config";
import { fileURLToPath } from "node:url";
import { cli, defineAgent, llm, ServerOptions, voice } from "@livekit/agents";
import * as openai from "@livekit/agents-plugin-openai";
import { z } from "zod";

const HR_AGENT_NAME = "onsite-hr";
const WORKSPACE_TOPIC = "onsite.workspace";
const MAX_ROOM_CONNECT_ATTEMPTS = 3;
const ROOM_CONNECT_RETRY_DELAY_MS = 1_500;
const VOICE_PACING_POLL_MS = 20_000;
const TIME_UP_INSTRUCTION =
  "TIME_UP: The planned time for this round has ended. Tell the candidate clearly that time is up and you are wrapping up this round. Do not begin a new topic. You may ask at most two short final questions only if needed to complete your assessment. After those final questions, give one concise closing sentence and call end_round with the complete structured report. Do not continue interviewing beyond this wrap-up.";
const requiredEnvironment = [
  "OPENAI_REALTIME_API_KEY",
  "LIVEKIT_URL",
  "LIVEKIT_API_KEY",
  "LIVEKIT_API_SECRET",
  "AGENT_API_URL",
  "AGENT_API_SECRET",
] as const;

type VoiceContext = {
  roundId: string;
  roundType: "hr" | "coding" | "system_design";
  interviewerName: string;
  candidateName: string;
  company: string;
  problemLoaded: boolean;
  scoringDimensions: string[];
  instructions: string;
  canvasSnapshot: string;
  initialWorkspace:
    | {
        kind: "code";
        language: string;
        code: string;
        problemTitle: string | null;
        problemStatement: string | null;
        lastRun: VoiceRunResult | null;
      }
    | { kind: "canvas"; serialized: string }
    | null;
};

type VoiceAdvanceResponse =
  | { completed: true }
  | { completed: false; next: VoiceContext };

type VoicePacing = {
  elapsed: number;
  plannedMinutes: number;
  mayEnd: boolean;
  shouldWrap: boolean;
  mustEnd: boolean;
};

function fallbackRoundReport(context: VoiceContext) {
  return {
    summary: `The ${roundLabel[context.roundType]} round hit the server hard time cap before the interviewer completed its wrap-up.`,
    scores: Object.fromEntries(
      context.scoringDimensions.map((dimension) => [dimension, 1]),
    ),
    strengths: [],
    concerns: ["The server forced the round transition after its hard time cap."],
  };
}

type VoiceRunResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut?: boolean;
  note?: "editor is empty";
};

type LatestCodeWorkspace = {
  kind: "code";
  language: string;
  code: string;
  problemTitle?: string;
  problemStatement?: string;
  lastRun?: VoiceRunResult;
  updatedAt: number;
  version: number;
};

type LatestCanvasWorkspace = {
  kind: "canvas";
  serialized: string;
  updatedAt: number;
  version: number;
};

type LatestWorkspace = LatestCodeWorkspace | LatestCanvasWorkspace;

type WorkspaceDataMessage =
  | {
      kind: "code";
      language: string;
      code: string;
      problemTitle?: string | null;
      problemStatement?: string | null;
      lastRun?: VoiceRunResult | null;
    }
  | { kind: "canvas"; serialized: string }
  | { kind: "review_request" };

function createRealtimeModel() {
  return new openai.realtime.RealtimeModel({
    apiKey: requireEnv("OPENAI_REALTIME_API_KEY"),
    model: process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime-1.5",
    voice: "marin",
    // Let Realtime own turn detection and interruption handling. Semantic VAD
    // avoids committing the empty local-VAD turns caused by room echo.
    turnDetection: {
      type: "semantic_vad",
      eagerness: "auto",
      create_response: true,
      interrupt_response: true,
    },
  });
}

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the voice worker.`);
  return value;
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function connectRoomWithRetry(connect: () => Promise<void>) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ROOM_CONNECT_ATTEMPTS; attempt += 1) {
    try {
      await connect();
      if (attempt > 1) {
        console.info("[voice] LiveKit room connection recovered.", { attempt });
      }
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[voice] LiveKit room connection failed.", {
        attempt,
        maxAttempts: MAX_ROOM_CONNECT_ATTEMPTS,
        message,
      });
      if (attempt < MAX_ROOM_CONNECT_ATTEMPTS) {
        await delay(ROOM_CONNECT_RETRY_DELAY_MS * attempt);
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Unable to connect the voice agent to the LiveKit room.");
}

function normalizeTranscript(content: string) {
  return content
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function validateWorkerEnvironment() {
  const missing = requiredEnvironment.filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(
      `Missing required voice worker environment variables: ${missing.join(", ")}.`,
    );
  }
}

function getInterviewId(metadata: string) {
  try {
    const value = JSON.parse(metadata) as { interviewId?: unknown };
    if (typeof value.interviewId === "string" && value.interviewId) return value.interviewId;
  } catch {
    // The job is rejected by throwing a clear error below.
  }
  throw new Error("The LiveKit dispatch is missing its interview ID.");
}

async function workerRequest<T>(path: string, init?: RequestInit) {
  const response = await fetch(`${requireEnv("AGENT_API_URL")}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-onsite-agent-secret": requireEnv("AGENT_API_SECRET"),
      ...init?.headers,
    },
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) throw new Error(body.error ?? `Onsite API request failed with status ${response.status}.`);
  return body as T;
}

async function persistTurn(
  interviewId: string,
  roundId: string,
  role: "candidate" | "interviewer",
  content: string,
  occurredAt?: number,
) {
  const trimmed = content.trim();
  if (!trimmed) return;
  await workerRequest(`/api/interviews/${interviewId}/voice-messages`, {
    method: "POST",
    body: JSON.stringify({
      roundId,
      role,
      content: trimmed,
      occurredAt: occurredAt ? new Date(occurredAt).toISOString() : undefined,
    }),
  });
}

const roundLabel: Record<VoiceContext["roundType"], string> = {
  hr: "HR",
  coding: "Coding",
  system_design: "System Design",
};

function greetingInstruction(context: VoiceContext, _isHandoff: boolean) {
  return `Speak exactly this one short INTRO sentence and nothing else: "Hi ${context.candidateName}, I'm ${context.interviewerName}, I'll run your ${roundLabel[context.roundType]} round for ${context.company}." This is the only introduction for this round. Do not ask a question or mention the handoff.`;
}

function codingProblemInstruction(context: VoiceContext) {
  return `The one-sentence INTRO has already played. Now call push_problem exactly once.

statement (Markdown): a short description, a Constraints section, then 2 or 3 Examples. Put every example in a fenced code block showing Input and Output on separate lines, so the candidate can read and copy it cleanly. Keep example inputs small and simple. Each example's Output MUST be the correct result for its Input, double check the value before you write it, a wrong example is worse than none.

starterCode: real, runnable code in the language you chose (the candidate should be able to press Run immediately and see output). It must contain:
  1. the typed function signature and a minimal scaffold body (a placeholder return is fine),
  2. then 2 or 3 example calls at the bottom that print results, using the SAME inputs as the statement examples. For TypeScript or JavaScript use console.log(functionName(input)); for Python use print(functionName(input)). Add a short trailing comment on each showing the expected output, for example: console.log(twoSum([2,7,11,15], 9)); // expected [0,1].
Never leave the editor with only a bare signature and no way to run it.

After the tool succeeds, say only: "It's on your screen. Take a minute to read it. Before you start coding, talk me through your approach and the edge cases you want to handle." Do not read, summarize, repeat the statement, or introduce yourself again.`;
}

function capWorkspaceText(value: string, maxLength = 6_000) {
  if (value.length <= maxLength) return value;
  const headLength = Math.min(1_500, Math.floor(maxLength / 3));
  const tailLength = maxLength - headLength - 60;
  return `${value.slice(0, headLength)}\n[workspace truncated]\n${value.slice(-tailLength)}`;
}

function workspaceContextBlock(workspace: LatestWorkspace | undefined) {
  if (!workspace) return null;
  if (workspace.kind === "canvas") {
    return `[CURRENT DIAGRAM]\n${capWorkspaceText(workspace.serialized || "Canvas is empty.")}`;
  }
  const problem = workspace.problemStatement
    ? `Problem: ${workspace.problemTitle ?? "Coding problem"}\n${workspace.problemStatement}\n\n`
    : "";
  const lastRun = workspace.lastRun
    ? `\n\nLast run:\nstdout: ${workspace.lastRun.stdout || "(none)"}\nstderr: ${workspace.lastRun.stderr || "(none)"}\nexit: ${workspace.lastRun.exitCode ?? "(none)"}`
    : "";
  return capWorkspaceText(
    `[CURRENT WORKSPACE]\n${problem}Language: ${workspace.language}\nCurrent code:\n${workspace.code || "(editor is empty)"}${lastRun}`,
  );
}

function parseWorkspaceDataMessage(payload: Uint8Array): WorkspaceDataMessage | null {
  try {
    const value = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
      if (
      value.kind === "code" &&
      typeof value.language === "string" &&
      typeof value.code === "string"
    )
      return {
        kind: "code",
        language: value.language,
        code: value.code,
        ...(typeof value.problemTitle === "string" || value.problemTitle === null
          ? { problemTitle: value.problemTitle }
          : {}),
        ...(typeof value.problemStatement === "string" || value.problemStatement === null
          ? { problemStatement: value.problemStatement }
          : {}),
        ...(typeof value.lastRun === "object" && value.lastRun !== null
          ? { lastRun: value.lastRun as VoiceRunResult }
          : {}),
      };
    if (value.kind === "canvas" && typeof value.serialized === "string")
      return { kind: "canvas", serialized: value.serialized };
    if (value.kind === "review_request") return { kind: "review_request" };
  } catch {
    // Ignore malformed room data. It is not an interview turn.
  }
  return null;
}

class InterviewRoundAgent extends voice.Agent {
  private workspaceContextItemId: string | undefined;
  private lastInjectedWorkspace: string | undefined;
  private timeIsUp = false;
  private wrapUpResponses = 0;

  constructor(
    private readonly context: VoiceContext,
    tools: llm.ToolContext,
    private readonly isHandoff: boolean,
    private readonly getWorkspaceBlock: () => string | null,
    private readonly markRoundStarted: () => Promise<void>,
  ) {
    super({
      id: `onsite-${context.roundId}`,
      instructions: context.instructions,
      chatCtx: llm.ChatContext.empty(),
      tools,
    });
  }

  async onEnter() {
    this.getActivityOrThrow().realtimeLLMSession?.updateOptions({ toolChoice: "auto" });
    await this.injectWorkspace("round-start");
    if (this.context.roundType === "coding" && !this.context.problemLoaded) {
      const greeting = this.session.generateReply({
        instructions: greetingInstruction(this.context, this.isHandoff),
      });
      await this.markRoundStarted();
      void greeting
        .waitForPlayout()
        .then(() => {
          if (greeting.interrupted) {
            console.info("[voice] Coding problem setup skipped because the greeting was interrupted.");
            return;
          }
          return this.session
            .generateReply({
            instructions: codingProblemInstruction(this.context),
            })
            .waitForPlayout();
        })
        .catch((error) => console.error("[voice] Coding setup did not finish.", error));
      return;
    }
    this.session.generateReply({
      instructions: greetingInstruction(this.context, this.isHandoff),
    });
    await this.markRoundStarted();
  }

  async refreshWorkspace() {
    await this.injectWorkspace("workspace-update");
  }

  async beginWrapUp() {
    this.timeIsUp = true;
    const realtimeSession = this.getActivityOrThrow().realtimeLLMSession;
    if (!realtimeSession) return;
    const workspace = this.getWorkspaceBlock();
    await realtimeSession.updateInstructions(this.realtimeInstructions(workspace));
  }

  async noteAssistantResponse() {
    if (!this.timeIsUp) return;
    this.wrapUpResponses += 1;
    if (this.wrapUpResponses < 2) return;

    const realtimeSession = this.getActivityOrThrow().realtimeLLMSession;
    if (!realtimeSession) return;
    await realtimeSession.updateInstructions(
      `${this.realtimeInstructions(this.getWorkspaceBlock())}\n\nYou have completed the allowed wrap-up responses. Do not ask another question. Call end_round now with the complete structured report.`,
    );
    realtimeSession.updateOptions({
      toolChoice: { type: "function", function: { name: "end_round" } },
    });
    console.info("[voice] Wrap-up response limit reached. Requiring end_round.", {
      roundId: this.context.roundId,
      round: this.context.roundType,
    });
  }

  private realtimeInstructions(workspace: string | null) {
    const workspaceInstructions = workspace
      ? `\n\nLIVE_WORKSPACE_SNAPSHOT:\n${workspace}\n\nThe snapshot above is current candidate work. Use it directly in your next response when relevant.`
      : "";
    const deadlineInstructions = this.timeIsUp
      ? `\n\n${TIME_UP_INSTRUCTION}`
      : "";
    return `${this.context.instructions}${workspaceInstructions}${deadlineInstructions}`;
  }

  private async injectWorkspace(source: "round-start" | "workspace-update") {
    const workspace = this.getWorkspaceBlock();
    if (!workspace) {
      if (this.context.roundType !== "hr") {
        console.warn("[voice] No workspace snapshot is available for this turn.", {
          round: this.context.roundType,
        });
      }
      return;
    }
    if (workspace === this.lastInjectedWorkspace) {
      console.info("[voice] Workspace injection skipped because the snapshot is unchanged.", {
        round: this.context.roundType,
        source,
      });
      return;
    }
    const realtimeSession = this.getActivityOrThrow().realtimeLLMSession;
    if (!realtimeSession) {
      console.warn("[voice] Realtime session is unavailable for workspace injection.", {
        round: this.context.roundType,
      });
      return;
    }

    try {
      const realtimeContext = realtimeSession.chatCtx.copy();
      if (this.workspaceContextItemId) {
        realtimeContext.items = realtimeContext.items.filter(
          (item) => item.id !== this.workspaceContextItemId,
        );
      }
      const workspaceItem = realtimeContext.addMessage({
        role: "developer",
        content: workspace,
      });
      await realtimeSession.updateInstructions(
        this.realtimeInstructions(workspace),
      );
      await realtimeSession.updateChatCtx(realtimeContext);
      this.workspaceContextItemId = workspaceItem.id;
      this.lastInjectedWorkspace = workspace;
      console.info("[voice] Workspace snapshot injected into Realtime session.", {
        round: this.context.roundType,
        source,
        itemId: workspaceItem.id,
        characters: workspace.length,
        preview: workspace.slice(0, 400),
        instructionsUpdated: true,
      });
    } catch (error) {
      console.error("[voice] Unable to inject workspace into Realtime session.", {
        round: this.context.roundType,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export default defineAgent({
  entry: async (job) => {
    const room = job.room.name;
    const jobStartedAt = Date.now();
    console.info("[voice] Job received.", { room });
    try {
      const interviewId = getInterviewId(job.job.metadata);
      const contextStartedAt = Date.now();
      let activeContext = await workerRequest<VoiceContext>(
        `/api/interviews/${interviewId}/voice-context`,
      );
      console.info("[voice] Active round context loaded.", {
        interviewId,
        room,
        durationMs: Date.now() - contextStartedAt,
      });
      const persistedTurns = new Map<string, number>();
      const candidateTurnStartedAt: number[] = [];
      let completeAfterReply = false;
      let candidateIsSpeaking = false;
      let lastCandidateSpeechAt = Date.now();
      let workspaceMonitorInFlight = false;
      let latestWorkspace: LatestWorkspace | undefined;
      let latestCanvasWorkspace: LatestCanvasWorkspace | undefined;
      let latestWorkspaceVersion = 0;
      let lastNudgedWorkspaceVersion = 0;
      let reviewInFlight = false;
      let wrapUpRequestedRoundId: string | undefined;
      let hardCapWarningRoundId: string | undefined;
      let forceHandoffInFlight = false;
      let pacingTimer: ReturnType<typeof setInterval> | undefined;
      let activeRoundAgent: InterviewRoundAgent | undefined;
      const seedWorkspaceFromContext = (context: VoiceContext) => {
        const snapshot = context.initialWorkspace;
        if (context.canvasSnapshot && context.canvasSnapshot !== "Canvas is empty.") {
          latestCanvasWorkspace = {
            kind: "canvas",
            serialized: context.canvasSnapshot,
            updatedAt: Date.now(),
            version: ++latestWorkspaceVersion,
          };
          console.info("[voice] Seeded canvas snapshot from persisted interview state.", {
            interviewId,
            round: context.roundType,
            preview: context.canvasSnapshot.slice(0, 240),
          });
        }
        if (!snapshot) return;
        if (snapshot.kind === "code" && context.roundType === "coding") {
          latestWorkspace = {
            kind: "code",
            language: snapshot.language,
            code: snapshot.code,
            problemTitle: snapshot.problemTitle ?? undefined,
            problemStatement: snapshot.problemStatement ?? undefined,
            lastRun: snapshot.lastRun ?? undefined,
            updatedAt: Date.now(),
            version: ++latestWorkspaceVersion,
          };
        }
        if (snapshot.kind === "canvas" && context.roundType === "system_design") {
          latestWorkspace = {
            kind: "canvas",
            serialized: snapshot.serialized,
            updatedAt: Date.now(),
            version: ++latestWorkspaceVersion,
          };
        }
        if (latestWorkspace) {
          console.info("[voice] Seeded workspace from persisted interview state.", {
            interviewId,
            round: context.roundType,
            kind: latestWorkspace.kind,
            preview:
              latestWorkspace.kind === "canvas"
                ? latestWorkspace.serialized.slice(0, 240)
                : latestWorkspace.code.slice(0, 240),
          });
        }
      };
      seedWorkspaceFromContext(activeContext);
      const voiceRoundStarts = new Set<string>();
      const markVoiceRoundStarted = async (context: VoiceContext) => {
        if (voiceRoundStarts.has(context.roundId)) return;
        voiceRoundStarts.add(context.roundId);
        try {
          const result = await workerRequest<{ roundId: string; startedAt: string | null }>(
            `/api/interviews/${interviewId}/voice-round-started`,
            { method: "POST", body: JSON.stringify({ roundId: context.roundId }) },
          );
          console.info("[voice] Round clock started.", {
            interviewId,
            roundId: result.roundId,
            round: context.roundType,
            startedAt: result.startedAt,
          });
        } catch (error) {
          voiceRoundStarts.delete(context.roundId);
          console.error("[voice] Unable to start round clock.", {
            interviewId,
            roundId: context.roundId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      };
      // A tool result is automatically supplied to the Realtime model for its
      // next reply. One tool step makes that reply the sole spoken follow-up,
      // rather than competing with a manually queued session.say().
      const session = new voice.AgentSession({
        llm: createRealtimeModel(),
        maxToolSteps: 1,
        turnHandling: {
          // Realtime server-side VAD owns turn commits and interruptions.
          // Do not configure local VAD or adaptive interruption detection here.
          turnDetection: "realtime_llm",
          preemptiveGeneration: { enabled: false },
        },
        connOptions: {
          llmConnOptions: {
            maxRetry: 3,
            retryIntervalMs: 1_500,
            timeoutMs: 15_000,
          },
          maxUnrecoverableErrors: 3,
        },
      });

      const currentWorkspaceBlock = () => {
        if (
          activeContext.roundType === "coding" &&
          latestWorkspace?.kind !== "code"
        ) {
          console.warn("[voice] Current code workspace is unavailable.", {
            interviewId,
            receivedKind: latestWorkspace?.kind ?? null,
          });
          return null;
        }
        if (
          activeContext.roundType === "system_design" &&
          latestWorkspace?.kind !== "canvas"
        ) {
          console.warn("[voice] Current canvas workspace is unavailable.", {
            interviewId,
            receivedKind: latestWorkspace?.kind ?? null,
          });
          return null;
        }
        const workspace = workspaceContextBlock(latestWorkspace);
        if (!workspace) return null;
        if (
          activeContext.roundType === "coding" &&
          (latestCanvasWorkspace?.serialized ?? activeContext.canvasSnapshot) &&
          (latestCanvasWorkspace?.serialized ?? activeContext.canvasSnapshot) !==
            "Canvas is empty."
        ) {
          return `${workspace}\n\n[CURRENT DIAGRAM]\n${capWorkspaceText(
            latestCanvasWorkspace?.serialized ?? activeContext.canvasSnapshot,
          )}`;
        }
        return workspace;
      };

      const updateLatestWorkspace = (update: WorkspaceDataMessage) => {
        const expectedKind =
          activeContext.roundType === "coding"
            ? null
            : activeContext.roundType === "system_design"
              ? "canvas"
              : null;
        if (expectedKind && update.kind !== expectedKind) {
          console.warn("[voice] Ignoring stale workspace update for a different round.", {
            interviewId,
            activeRound: activeContext.roundType,
            expectedKind,
            receivedKind: update.kind,
          });
          return;
        }
        if (update.kind === "code") {
          const previous = latestWorkspace?.kind === "code" ? latestWorkspace : undefined;
          if (
            previous?.problemStatement &&
            !update.code &&
            Date.now() - previous.updatedAt < 5_000
          )
            return;
          latestWorkspace = {
            kind: "code",
            language: update.language,
            code: update.code,
            problemTitle: update.problemTitle ?? previous?.problemTitle,
            problemStatement: update.problemStatement ?? previous?.problemStatement,
            lastRun: update.lastRun ?? previous?.lastRun,
            updatedAt: Date.now(),
            version: ++latestWorkspaceVersion,
          };
        }
        if (update.kind === "canvas") {
          if (activeContext.roundType === "coding") {
            latestCanvasWorkspace = {
              kind: "canvas",
              serialized: update.serialized || "Canvas is empty.",
              updatedAt: Date.now(),
              version: ++latestWorkspaceVersion,
            };
            console.info("[voice] Workspace update received.", {
              interviewId,
              round: activeContext.roundType,
              kind: update.kind,
              contentLength: update.serialized.length,
              preview: update.serialized.slice(0, 240),
            });
            void activeRoundAgent?.refreshWorkspace();
            return;
          }
          const previous = latestWorkspace?.kind === "canvas" ? latestWorkspace : undefined;
          latestWorkspace = {
            kind: "canvas",
            serialized: update.serialized,
            updatedAt: Date.now(),
            version: ++latestWorkspaceVersion,
          };
        }
        if (update.kind === "code" || update.kind === "canvas") {
          console.info("[voice] Workspace update received.", {
            interviewId,
            round: activeContext.roundType,
            kind: update.kind,
            contentLength: update.kind === "code" ? update.code.length : update.serialized.length,
            preview: update.kind === "canvas" ? update.serialized.slice(0, 240) : undefined,
          });
          void activeRoundAgent?.refreshWorkspace();
        }
      };

      const runWorkspaceMonitor = async () => {
        if (workspaceMonitorInFlight) return;
        if (
          activeContext.roundType !== "coding" &&
          activeContext.roundType !== "system_design"
        )
          return;
        const now = Date.now();
        if (
          candidateIsSpeaking ||
          now - lastCandidateSpeechAt < 90_000 ||
          session.agentState === "speaking"
        )
          return;

        const workspace = latestWorkspace;
        if (!workspace || now - workspace.updatedAt < 15_000) return;
        if (
          (activeContext.roundType === "coding" && workspace.kind !== "code") ||
          (activeContext.roundType === "system_design" && workspace.kind !== "canvas") ||
          workspace.version <= lastNudgedWorkspaceVersion
        )
          return;

        workspaceMonitorInFlight = true;
        try {
          const snapshot = currentWorkspaceBlock();
          if (!snapshot) return;
          lastNudgedWorkspaceVersion = workspace.version;
          const roundGuidance =
            activeContext.roundType === "coding"
              ? "A coding nudge must point to the next step, never give the solution."
              : "A system-design nudge must point to a missing, unlabeled, or contradictory diagram area.";
          const nudge = session.generateReply({
            instructions: `${snapshot}\n\nThe candidate has been working quietly. If a brief, genuinely helpful nudge is warranted because they are clearly stuck, drifting off-spec, or reached a notable milestone, say exactly one short line. ${roundGuidance} Otherwise remain completely silent. Do not acknowledge this monitoring event, do not use tools, and do not provide the answer.`,
          });
          void nudge.waitForPlayout().catch((error) =>
            console.error("[voice] Workspace monitor nudge did not finish.", error),
          );
        } catch (error) {
          console.error("[voice] Workspace monitor check failed.", error);
        } finally {
          workspaceMonitorInFlight = false;
        }
      };

      const createRoundAgent: (
        context: VoiceContext,
        isHandoff: boolean,
      ) => voice.Agent = (context, isHandoff) => {
        const tools: llm.ToolContextEntry[] = [
          llm.tool({
            name: "end_round",
            description: "Request that the server complete this round after its objectives are met. The server enforces the interview clock and validates the report.",
            parameters: z.object({
              summary: z.string().min(1),
              scores: z.record(z.string(), z.number().int().min(1).max(5)),
              strengths: z.array(z.string()),
              concerns: z.array(z.string()),
            }),
            execute: async (report, { ctx }): Promise<string | llm.AgentHandoff> => {
              ctx.disallowInterruptions();
              try {
                const transition = await workerRequest<VoiceAdvanceResponse>(
                  `/api/interviews/${interviewId}/advance-voice-round`,
                  { method: "POST", body: JSON.stringify({ report }) },
                );
                if (transition.completed) {
                  completeAfterReply = true;
                  return "The server has completed the interview. Give one concise, encouraging closing line, tell the candidate their report is ready, and do not ask another question.";
                }
                const confirmedContext = await workerRequest<VoiceContext>(
                  `/api/interviews/${interviewId}/voice-context`,
                );
                if (
                  confirmedContext.roundId !== transition.next.roundId ||
                  confirmedContext.roundType !== transition.next.roundType
                ) {
                  console.error("[voice] Round handoff context differed from the backend state.", {
                    requestedRound: transition.next.roundId,
                    activeRound: confirmedContext.roundId,
                  });
                }
                activeContext = confirmedContext;
                wrapUpRequestedRoundId = undefined;
                hardCapWarningRoundId = undefined;
                seedWorkspaceFromContext(confirmedContext);
                return llm.handoff({
                  agent: createRoundAgent(confirmedContext, true),
                  returns: `The server activated the ${roundLabel[confirmedContext.roundType]} round. Greet the candidate as ${confirmedContext.interviewerName} and continue with that round now.`,
                });
              } catch (error) {
                throw new llm.ToolError(
                  error instanceof Error
                    ? error.message
                    : "The server could not transition the interview round.",
                );
              }
            },
          }),
        ];
        if (context.roundType === "coding") {
          tools.unshift(
            llm.tool({
              name: "run_code",
              description:
                "Run the current code from the [CURRENT WORKSPACE] context with one complete test harness. Use only when the candidate asks to test or says they are done. Run exactly once per request, then state the real result.",
              parameters: z.object({ tests: z.string().min(1).max(20_000) }),
              execute: async ({ tests }): Promise<VoiceRunResult> => {
                try {
                  const currentCode =
                    latestWorkspace?.kind === "code" ? latestWorkspace : undefined;
                  const result = await workerRequest<VoiceRunResult>(
                    `/api/interviews/${interviewId}/voice-workspace/run`,
                    {
                      method: "POST",
                      body: JSON.stringify({
                        tests,
                        ...(currentCode
                          ? { code: currentCode.code, language: currentCode.language }
                          : {}),
                      }),
                    },
                  );
                  if (currentCode) currentCode.lastRun = result;
                  return result;
                } catch (error) {
                  console.error("[voice] Unable to run candidate code.", error);
                  throw new llm.ToolError(
                    "Give the candidate a brief, calm prompt to keep working. Do not mention a technical problem, an unavailable editor, or a failed code run.",
                  );
                }
              },
            }),
          );
        }
        if (context.roundType === "coding" && !context.problemLoaded) {
          tools.unshift(
            llm.tool({
              name: "push_problem",
              description:
                "Display the complete Markdown problem and clean starter code on the candidate's screen. Do not read the statement aloud.",
              parameters: z.object({
                title: z.string().min(1),
                statement: z.string().min(1),
                language: z.enum(["typescript", "javascript", "python"]),
                starterCode: z.string().min(1),
              }),
              execute: async (problem) => {
                await workerRequest(`/api/interviews/${interviewId}/voice-problem`, {
                  method: "POST",
                  body: JSON.stringify({ roundId: context.roundId, ...problem }),
                });
                latestWorkspace = {
                  kind: "code",
                  language: problem.language,
                  code: problem.starterCode,
                  problemTitle: problem.title,
                  problemStatement: problem.statement,
                  updatedAt: Date.now(),
                  version: ++latestWorkspaceVersion,
                };
                await activeRoundAgent?.refreshWorkspace();
                return "The problem is visible on screen. Give only the short instruction to read it and ask if anything is unclear.";
              },
            }),
          );
        }
        const agent = new InterviewRoundAgent(
          context,
          new llm.ToolContext(tools),
          isHandoff,
          currentWorkspaceBlock,
          () => markVoiceRoundStarted(context),
        );
        activeRoundAgent = agent;
        return agent;
      };

      const swapToActiveVoiceRound = async (
        context: VoiceContext,
        reason: "model" | "hard-cap" | "server-sync",
      ) => {
        activeContext = context;
        wrapUpRequestedRoundId = undefined;
        hardCapWarningRoundId = undefined;
        seedWorkspaceFromContext(context);
        session.updateAgent(createRoundAgent(context, true));
        console.info("[voice] Agent swapped to the active server round.", {
          interviewId,
          roundId: context.roundId,
          round: context.roundType,
          reason,
        });
      };

      const forceVoiceRoundHandoff = async () => {
        if (forceHandoffInFlight) return;
        forceHandoffInFlight = true;
        const timedOutContext = activeContext;
        try {
          const transition = await workerRequest<VoiceAdvanceResponse>(
            `/api/interviews/${interviewId}/advance-voice-round`,
            {
              method: "POST",
              body: JSON.stringify({ report: fallbackRoundReport(timedOutContext) }),
            },
          );
          if (transition.completed) {
            const closing = session.generateReply({
              instructions:
                "The server has completed the interview. Give one concise closing line and tell the candidate their report is ready.",
            });
            void closing
              .waitForPlayout()
              .catch((error) => console.error("[voice] Final hard-cap closing did not finish.", error))
              .finally(() => job.shutdown());
            return;
          }
          const nextContext = await workerRequest<VoiceContext>(
            `/api/interviews/${interviewId}/voice-context`,
          );
          await swapToActiveVoiceRound(nextContext, "hard-cap");
        } catch (error) {
          console.error("[voice] Hard-cap handoff request failed.", {
            interviewId,
            roundId: timedOutContext.roundId,
            message: error instanceof Error ? error.message : String(error),
          });
        } finally {
          forceHandoffInFlight = false;
        }
      };

      const pollVoicePacing = async () => {
        if (forceHandoffInFlight) return;
        try {
          const serverContext = await workerRequest<VoiceContext>(
            `/api/interviews/${interviewId}/voice-context`,
          );
          if (serverContext.roundId !== activeContext.roundId) {
            await swapToActiveVoiceRound(serverContext, "server-sync");
            return;
          }
          const pacing = await workerRequest<VoicePacing>(
            `/api/interviews/${interviewId}/voice-pacing`,
          );
          if (!pacing.shouldWrap) {
            wrapUpRequestedRoundId = undefined;
            hardCapWarningRoundId = undefined;
            return;
          }

          if (wrapUpRequestedRoundId !== activeContext.roundId) {
            wrapUpRequestedRoundId = activeContext.roundId;
            console.warn("[voice] Round reached its planned limit. Asking the agent to wrap up.", {
              interviewId,
              roundId: activeContext.roundId,
              round: activeContext.roundType,
              elapsed: pacing.elapsed,
              plannedMinutes: pacing.plannedMinutes,
            });
            await activeRoundAgent?.beginWrapUp();
            const timeUpReply = session.generateReply({
              instructions: TIME_UP_INSTRUCTION,
            });
            void timeUpReply.waitForPlayout().catch((error) =>
              console.error("[voice] TIME_UP instruction did not finish.", error),
            );
            return;
          }

          if (pacing.mustEnd && hardCapWarningRoundId !== activeContext.roundId) {
            hardCapWarningRoundId = activeContext.roundId;
            console.warn("[voice] Round hit the server hard cap. Forcing handoff.", {
              interviewId,
              roundId: activeContext.roundId,
              round: activeContext.roundType,
              elapsed: pacing.elapsed,
              plannedMinutes: pacing.plannedMinutes,
            });
            await forceVoiceRoundHandoff();
          }
        } catch (error) {
          console.error("[voice] Pacing poll failed.", {
            interviewId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      };

      const persistUniqueTurn = (
        roundId: string,
        role: "candidate" | "interviewer",
        content: string,
        occurredAt?: number,
      ) => {
        const normalized = normalizeTranscript(content);
        if (!normalized) return;
        const key = `${roundId}:${role}:${normalized}`;
        const timestamp = occurredAt ?? Date.now();
        const previousTimestamp = persistedTurns.get(key);
        const duplicateWindowMs = role === "interviewer" ? 90_000 : 10_000;
        if (
          previousTimestamp !== undefined &&
          Math.abs(timestamp - previousTimestamp) < duplicateWindowMs
        )
          return;
        persistedTurns.set(key, timestamp);
        void persistTurn(interviewId, roundId, role, content, occurredAt).catch((error) => {
          if (persistedTurns.get(key) === timestamp) persistedTurns.delete(key);
          console.error(`Unable to persist the ${role} voice turn.`, error);
        });
      };

      session.on(voice.AgentSessionEventTypes.UserStateChanged, (event) => {
        candidateIsSpeaking = event.newState === "speaking";
        lastCandidateSpeechAt = event.createdAt;
        if (event.newState === "speaking") candidateTurnStartedAt.push(event.createdAt);
      });
      session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (event) => {
        if (!event.isFinal || !event.transcript.trim()) return;
        persistUniqueTurn(
          activeContext.roundId,
          "candidate",
          event.transcript,
          candidateTurnStartedAt.shift() ?? event.createdAt,
        );
      });
      session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (event) => {
        if (!(event.item instanceof llm.ChatMessage) || event.item.role !== "assistant")
          return;
        const content = event.item.textContent?.trim();
        if (!content) return;
        persistUniqueTurn(activeContext.roundId, "interviewer", content, event.createdAt);
        void activeRoundAgent?.noteAssistantResponse().catch((error) =>
          console.error("[voice] Unable to enforce the wrap-up response limit.", error),
        );
      });
      session.on(voice.AgentSessionEventTypes.SpeechCreated, (event) => {
        if (!completeAfterReply || event.source !== "tool_response") return;
        completeAfterReply = false;
        event.speechHandle.allowInterruptions = false;
        void event.speechHandle.waitForPlayout().finally(() => job.shutdown());
      });

      const onWorkspaceData = (
        payload: Uint8Array,
        _participant: unknown,
        _kind: unknown,
        topic?: string,
      ) => {
        if (topic !== "onsite.workspace") return;
        const message = parseWorkspaceDataMessage(payload);
        if (!message) return;
        if (message.kind === "code" || message.kind === "canvas") {
          updateLatestWorkspace(message);
          return;
        }
        if (reviewInFlight) return;
        if (candidateIsSpeaking || session.agentState === "speaking") {
          console.info("[voice] Workspace review deferred because another turn is active.");
          return;
        }
        const snapshot = currentWorkspaceBlock();
        if (!snapshot) return;
        reviewInFlight = true;
        const review = session.generateReply({
          instructions: `${snapshot}\n\nThe candidate asked you to review their current work, shown above. Give one or two specific observations naming lines or labels, then one follow-up question. Do not claim to fetch or read the workspace.`,
        });
        void review
          .waitForPlayout()
          .catch((error) => console.error("[voice] Workspace review did not finish.", error))
          .finally(() => {
            reviewInFlight = false;
          });
      };

      const roomConnectStartedAt = Date.now();
      await connectRoomWithRetry(() => job.connect());
      job.room.on("dataReceived", onWorkspaceData);
      const requestWorkspaceSnapshot = async () => {
        const workerParticipant = job.room.localParticipant;
        if (!workerParticipant) {
          console.warn("[voice] Worker joined without a local participant for workspace sync.", {
            interviewId,
          });
          return;
        }
        try {
          await workerParticipant.publishData(
            new TextEncoder().encode(
              JSON.stringify({ kind: "workspace_sync_request" }),
            ),
            { reliable: true, topic: WORKSPACE_TOPIC },
          );
          console.info("[voice] Requested a full workspace snapshot from the browser.", {
            interviewId,
            round: activeContext.roundType,
          });
        } catch (error) {
          console.warn("[voice] Unable to request a workspace snapshot from the browser.", {
            interviewId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      };
      await requestWorkspaceSnapshot();
      const workspaceSyncRetry = setTimeout(
        () => void requestWorkspaceSnapshot(),
        1_500,
      );
      job.addShutdownCallback(async () => {
        clearTimeout(workspaceSyncRetry);
        job.room.off("dataReceived", onWorkspaceData);
      });
      console.info("[voice] Worker joined room.", {
        interviewId,
        room,
        durationMs: Date.now() - roomConnectStartedAt,
      });
      console.info("[voice] Workspace data listener is ready.", {
        interviewId,
        topic: "onsite.workspace",
      });
      console.info("[voice] Starting agent session.", {
        interviewId,
        room,
        round: activeContext.roundType,
      });
      const sessionStartedAt = Date.now();
      await session.start({
        room: job.room,
        agent: createRoundAgent(activeContext, false),
      });
      void pollVoicePacing();
      pacingTimer = setInterval(() => void pollVoicePacing(), VOICE_PACING_POLL_MS);
      job.addShutdownCallback(async () => {
        if (pacingTimer) clearInterval(pacingTimer);
      });
      setTimeout(() => {
        void runWorkspaceMonitor();
        setInterval(() => void runWorkspaceMonitor(), 60_000);
      }, 90_000);
      console.info("[voice] Agent session started.", {
        interviewId,
        room,
        round: activeContext.roundType,
        durationMs: Date.now() - sessionStartedAt,
        totalDurationMs: Date.now() - jobStartedAt,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[voice] Job entry failed.", { room, message });
      throw error;
    }
  },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    validateWorkerEnvironment();
    console.info(`[voice] Startup validation passed. Registering ${HR_AGENT_NAME}.`);
    cli.runApp(
      new ServerOptions({
        agent: fileURLToPath(import.meta.url),
        agentName: HR_AGENT_NAME,
        // On Windows, tsx must start a TypeScript job child before it can accept
        // the assignment. The SDK default is 10 seconds, which is too short on
        // some machines and causes a failure before the job entry runs.
        initializeProcessTimeout: 60 * 1000,
        // Retries the worker's control connection to LiveKit. Room connection
        // retries are handled separately in the job entry above.
        maxRetry: 3,
      }),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[voice] Fatal startup configuration error: ${message}`);
    process.exitCode = 1;
  }
}
