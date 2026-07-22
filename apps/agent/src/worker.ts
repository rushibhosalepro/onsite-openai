import "dotenv/config";
import { fileURLToPath } from "node:url";
import { cli, defineAgent, llm, ServerOptions, voice } from "@livekit/agents";
import * as openai from "@livekit/agents-plugin-openai";
import { z } from "zod";

const HR_AGENT_NAME = "onsite-hr";
const WORKSPACE_TOPIC = "onsite.workspace";
const ROUND_SYNC_TOPIC = "onsite.round";
const MAX_ROOM_CONNECT_ATTEMPTS = 3;
const ROOM_CONNECT_RETRY_DELAY_MS = 1_500;
const VOICE_PACING_POLL_MS = 20_000;
const WORKSPACE_EDIT_REACT_MS = 4_500;
const WORKSPACE_REACT_MIN_GAP_MS = 12_000;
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
  designChallenge?: string;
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
      kind: "workspace_snapshot";
      code?: {
        language: string;
        code: string;
        problemTitle?: string | null;
        problemStatement?: string | null;
        lastRun?: VoiceRunResult | null;
      };
      canvas?: string;
    }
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
  const model = new openai.realtime.RealtimeModel({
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
  // LiveKit 1.5.2 attempts to serialize internal agent_config_update records
  // when an interrupted response is removed. The OpenAI Realtime adapter does
  // not support that record type, so use our explicit workspace updates instead.
  (model.capabilities as { midSessionChatCtxUpdate: boolean }).midSessionChatCtxUpdate = false;
  return model;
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
  if (context.roundType === "coding") {
    return `Open the Coding round in your own natural voice. In two or three short spoken sentences, greet ${context.candidateName}, say you are ${context.interviewerName} from ${context.company}, and explain the flow conversationally: you will put up a problem, want to hear their initial thinking before implementation, and they can sketch on the canvas if useful. Do not recite a template, sound like you are reading instructions, ask another question yet, mention a handoff, or introduce yourself again.`;
  }
  return `Give one short, warm spoken introduction in your own words: greet ${context.candidateName} by name, say you are ${context.interviewerName}, and that you will run their ${roundLabel[context.roundType]} round for ${context.company}. Keep it to a sentence or two and sound natural on a call, not scripted. This is the only introduction for this round. Do not ask a question or mention the handoff.`;
}

function codingProblemInstruction(context: VoiceContext) {
  return `The one-sentence INTRO has already played. Now call push_problem exactly once.

statement (Markdown): use these headings in order: ## Problem, ## Function signature, ## Input, ## Output, ## Constraints, ## Examples. Function signature is one fenced code block in the selected language. Give 2 or 3 small examples, each with Input and Output on separate lines. Every stated output MUST be correct, double check it before you write it.

starterCode: real, runnable code in the language you chose (the candidate should be able to press Run immediately and see output). It must contain:
  1. the typed function signature and a minimal scaffold body (a placeholder return is fine),
  2. then 2 or 3 example calls at the bottom that print results, using the SAME inputs as the statement examples. For TypeScript or JavaScript use console.log(functionName(input)); for Python use print(functionName(input)). Add a short trailing comment on each showing the expected output, for example: console.log(twoSum([2,7,11,15], 9)); // expected [0,1].
Never leave the editor with only a bare signature and no way to run it.

sampleTests: provide 2 to 4 candidate-visible tests. Each has a short name, a readable input description, one runnable statement that calls the function and prints only the result, and the exact expected output. Cover the main case plus at least one edge case.

After the tool succeeds, say exactly: "I've put it on your screen. Take a minute to read it, then talk me through your initial approach." Do not read, summarize, solve, analyze examples, discuss the starter code, restate the interview process, or introduce yourself again. Then wait for the candidate.`;
}

function openingQuestionInstruction(context: VoiceContext) {
  if (context.roundType === "hr") {
    return `The introduction has already played. Ask your first HR question now. Ground it in one specific project, achievement, transition, or claim from ${context.candidateName}'s resume. Do not ask a generic "tell me about yourself" question, mention the handoff, or introduce yourself again. Ask exactly one concise question, then wait.`;
  }

  if (context.roundType === "system_design") {
    return `The introduction has already played. Present this exact production system-design prompt now: ${context.designChallenge ?? "Design a real-time notification platform that reliably delivers product alerts across web and mobile clients."} Then stop and let the candidate ask clarifying questions. State the user-facing goal and leave requirements deliberately ambiguous. Never ask them to design a profile form, name and email fields, a static CRUD screen, or a UI component. Do not offer an architecture, mention the handoff, or introduce yourself again.`;
  }

  return "";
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
    if (value.kind === "workspace_snapshot") {
      const codeValue =
        typeof value.code === "object" && value.code !== null
          ? (value.code as Record<string, unknown>)
          : null;
      const code =
        codeValue &&
        typeof codeValue.language === "string" &&
        typeof codeValue.code === "string"
          ? {
              language: codeValue.language,
              code: codeValue.code,
              ...(typeof codeValue.problemTitle === "string" || codeValue.problemTitle === null
                ? { problemTitle: codeValue.problemTitle }
                : {}),
              ...(typeof codeValue.problemStatement === "string" ||
              codeValue.problemStatement === null
                ? { problemStatement: codeValue.problemStatement }
                : {}),
              ...(typeof codeValue.lastRun === "object" && codeValue.lastRun !== null
                ? { lastRun: codeValue.lastRun as VoiceRunResult }
                : {}),
            }
          : undefined;
      const canvas = typeof value.canvas === "string" ? value.canvas : undefined;
      if (code || canvas !== undefined)
        return {
          kind: "workspace_snapshot",
          ...(code ? { code } : {}),
          ...(canvas !== undefined ? { canvas } : {}),
        };
    }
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
    const greeting = this.session.generateReply({
      instructions: greetingInstruction(this.context, this.isHandoff),
    });
    await this.markRoundStarted();
    const opening = openingQuestionInstruction(this.context);
    if (opening) {
      void greeting
        .waitForPlayout()
        .then(() => {
          if (greeting.interrupted) return;
          return this.session.generateReply({ instructions: opening }).waitForPlayout();
        })
        .catch((error) =>
          console.error("[voice] Round opening did not finish.", error),
        );
    }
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
      realtimeContext.items = realtimeContext.items.filter(
        (item) =>
          item.type !== "agent_config_update" &&
          item.id !== this.workspaceContextItemId,
      );
      const workspaceItem = realtimeContext.addMessage({
        role: "developer",
        content: workspace,
      });
      await realtimeSession.updateChatCtx(realtimeContext);
      this.workspaceContextItemId = workspaceItem.id;
      this.lastInjectedWorkspace = workspace;
      console.info("[voice] Workspace snapshot injected into Realtime session.", {
        round: this.context.roundType,
        source,
        characters: workspace.length,
        preview: workspace.slice(0, 400),
        contextUpdated: true,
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
      let latestCodeWorkspace: LatestCodeWorkspace | undefined;
      let latestCanvasWorkspace: LatestCanvasWorkspace | undefined;
      let latestWorkspaceVersion = 0;
      let lastNudgedWorkspaceVersion = 0;
      let reviewInFlight = false;
      let editReactTimer: ReturnType<typeof setTimeout> | undefined;
      let lastReactedVersion = 0;
      let lastReactionAt = 0;
      let wrapUpRequestedRoundId: string | undefined;
      let hardCapWarningRoundId: string | undefined;
      let forceHandoffInFlight = false;
      let pacingTimer: ReturnType<typeof setInterval> | undefined;
      let activeRoundAgent: InterviewRoundAgent | undefined;
      const publishVoiceState = async (
        context: VoiceContext,
        reason: "model" | "hard-cap" | "server-sync",
        completed = false,
      ) => {
        const workerParticipant = job.room.localParticipant;
        if (!workerParticipant) return;
        try {
          await workerParticipant.publishData(
            new TextEncoder().encode(
              JSON.stringify({
                kind: completed ? "interview_completed" : "round_changed",
                roundId: context.roundId,
                roundType: context.roundType,
                reason,
              }),
            ),
            { reliable: true, topic: ROUND_SYNC_TOPIC },
          );
          console.info("[voice] Published round state to the browser.", {
            interviewId,
            roundId: context.roundId,
            round: context.roundType,
            reason,
            completed,
          });
        } catch (error) {
          console.warn("[voice] Unable to publish round state to the browser.", {
            interviewId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      };
      const seedWorkspaceFromContext = (context: VoiceContext) => {
        latestCodeWorkspace = undefined;
        latestCanvasWorkspace = undefined;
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
          latestCodeWorkspace = {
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
          latestCanvasWorkspace = {
            kind: "canvas",
            serialized: snapshot.serialized,
            updatedAt: Date.now(),
            version: ++latestWorkspaceVersion,
          };
        }
        const seededWorkspace =
          context.roundType === "coding"
            ? latestCodeWorkspace
            : latestCanvasWorkspace;
        if (seededWorkspace) {
          console.info("[voice] Seeded workspace from persisted interview state.", {
            interviewId,
            round: context.roundType,
            kind: seededWorkspace.kind,
            preview:
              seededWorkspace.kind === "canvas"
                ? seededWorkspace.serialized.slice(0, 240)
                : seededWorkspace.code.slice(0, 240),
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
        if (activeContext.roundType === "coding" && !latestCodeWorkspace) {
          console.warn("[voice] Current code workspace is unavailable.", {
            interviewId,
            receivedKind: null,
          });
          return null;
        }
        if (activeContext.roundType === "system_design" && !latestCanvasWorkspace) {
          console.warn("[voice] Current canvas workspace is unavailable.", {
            interviewId,
            receivedKind: null,
          });
          return null;
        }
        const primaryWorkspace =
          activeContext.roundType === "coding"
            ? latestCodeWorkspace
            : latestCanvasWorkspace;
        const workspace = workspaceContextBlock(primaryWorkspace);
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
        if (update.kind === "workspace_snapshot") {
          if (activeContext.roundType === "coding" && update.code) {
            const previous = latestCodeWorkspace;
            latestCodeWorkspace = {
              kind: "code",
              language: update.code.language,
              code: update.code.code,
              problemTitle: update.code.problemTitle ?? previous?.problemTitle,
              problemStatement:
                update.code.problemStatement ?? previous?.problemStatement,
              lastRun: update.code.lastRun ?? previous?.lastRun,
              updatedAt: Date.now(),
              version: ++latestWorkspaceVersion,
            };
          }
          if (
            (activeContext.roundType === "coding" ||
              activeContext.roundType === "system_design") &&
            update.canvas !== undefined
          ) {
            latestCanvasWorkspace = {
              kind: "canvas",
              serialized: update.canvas || "Canvas is empty.",
              updatedAt: Date.now(),
              version: ++latestWorkspaceVersion,
            };
          }
          console.info("[voice] Combined workspace snapshot received.", {
            interviewId,
            round: activeContext.roundType,
            codeLength: update.code?.code.length ?? 0,
            codePreview: update.code?.code.slice(0, 240),
            canvasLength: update.canvas?.length ?? 0,
            canvasPreview: update.canvas?.slice(0, 240),
          });
          void activeRoundAgent?.refreshWorkspace();
          return;
        }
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
          const previous = latestCodeWorkspace;
          if (
            previous?.problemStatement &&
            !update.code &&
            Date.now() - previous.updatedAt < 5_000
          )
            return;
          latestCodeWorkspace = {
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
          latestCanvasWorkspace = {
            kind: "canvas",
            serialized: update.serialized || "Canvas is empty.",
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
          scheduleEditReaction();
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

        const workspace =
          activeContext.roundType === "coding"
            ? latestCodeWorkspace
            : latestCanvasWorkspace;
        if (!workspace || now - workspace.updatedAt < 15_000) return;
        if (workspace.version <= lastNudgedWorkspaceVersion)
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

      // Fires a short time after the candidate stops editing (debounced), so the
      // interviewer reacts to what they actually wrote or drew without being told.
      const reactToWorkspaceEdit = () => {
        editReactTimer = undefined;
        if (
          activeContext.roundType !== "coding" &&
          activeContext.roundType !== "system_design"
        )
          return;
        if (reviewInFlight || workspaceMonitorInFlight) return;
        if (candidateIsSpeaking || session.agentState === "speaking") return;
        const now = Date.now();
        if (now - lastReactionAt < WORKSPACE_REACT_MIN_GAP_MS) return;
        const workspace =
          activeContext.roundType === "coding"
            ? latestCodeWorkspace
            : latestCanvasWorkspace;
        if (!workspace || workspace.version <= lastReactedVersion) return;
        const snapshot = currentWorkspaceBlock();
        if (!snapshot) return;
        lastReactedVersion = workspace.version;
        lastNudgedWorkspaceVersion = workspace.version;
        lastReactionAt = now;
        const guidance =
          activeContext.roundType === "coding"
            ? "React to the specific change in the code: a concrete bug you now see, a genuine improvement worth acknowledging, or one focused question about a line. Refer to the actual code. Never write or dictate the fix."
            : "React to the specific change on the canvas: a new or changed component or connection, or a gap worth questioning. Refer to the actual shapes and labels.";
        const reply = session.generateReply({
          instructions: `${snapshot}\n\nThe candidate just edited their workspace and paused. If there is something genuinely worth saying about what changed, say one short, natural line about that specific change. ${guidance} Follow your interviewer rules and never give the solution. If nothing meaningful changed or this is not a good moment, stay completely silent. Do not use tools and do not acknowledge this monitoring event.`,
        });
        void reply
          .waitForPlayout()
          .catch((error) =>
            console.error("[voice] Workspace edit reaction did not finish.", error),
          );
      };

      const scheduleEditReaction = () => {
        if (editReactTimer) clearTimeout(editReactTimer);
        editReactTimer = setTimeout(reactToWorkspaceEdit, WORKSPACE_EDIT_REACT_MS);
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
                  await publishVoiceState(activeContext, "model", true);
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
                await publishVoiceState(confirmedContext, "model");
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
                  const currentCode = latestCodeWorkspace;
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
                sampleTests: z.array(
                  z.object({
                    name: z.string().min(1),
                    input: z.string().min(1),
                    expectedOutput: z.string().min(1),
                    code: z.string().min(1),
                  }),
                ).min(2).max(4),
              }),
              execute: async (problem) => {
                await workerRequest(`/api/interviews/${interviewId}/voice-problem`, {
                  method: "POST",
                  body: JSON.stringify({ roundId: context.roundId, ...problem }),
                });
                latestCodeWorkspace = {
                  kind: "code",
                  language: problem.language,
                  code: problem.starterCode,
                  problemTitle: problem.title,
                  problemStatement: problem.statement,
                  updatedAt: Date.now(),
                  version: ++latestWorkspaceVersion,
                };
                await activeRoundAgent?.refreshWorkspace();
                return "The problem and candidate-visible test cases are on screen. Say exactly: 'I've put it on your screen. Take a minute to read it, then talk me through your initial approach.' Do not explain, solve, summarize, analyze examples, or discuss the starter code. Then wait for the candidate.";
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
        if (editReactTimer) clearTimeout(editReactTimer);
        editReactTimer = undefined;
        seedWorkspaceFromContext(context);
        session.updateAgent(createRoundAgent(context, true));
        await publishVoiceState(context, reason);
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
            await publishVoiceState(timedOutContext, "hard-cap", true);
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
              instructions:
                "The server has reached this round's planned time. Give one short, warm closing line now. Do not ask another question, do not call a tool in this response, and do not start a new topic.",
              toolChoice: "none",
            });
            void timeUpReply
              .waitForPlayout()
              .then(() => {
                if (
                  timeUpReply.interrupted ||
                  activeContext.roundId !== wrapUpRequestedRoundId ||
                  forceHandoffInFlight
                )
                  return;
                const requestReport = (attempt = 0) => {
                  if (
                    activeContext.roundId !== wrapUpRequestedRoundId ||
                    forceHandoffInFlight
                  )
                    return;
                  if (
                    candidateIsSpeaking ||
                    session.agentState === "speaking" ||
                    session.agentState === "thinking"
                  ) {
                    if (attempt < 8)
                      setTimeout(() => requestReport(attempt + 1), 750);
                    return;
                  }
                  const endRound = session.generateReply({
                    instructions:
                      "Your closing line has played. Call end_round now with the complete structured report. Do not say anything else and do not ask another question.",
                    toolChoice: "required",
                  });
                  void endRound.waitForPlayout().catch((error) =>
                    console.error("[voice] Automatic wrap-up did not finish.", error),
                  );
                };
                setTimeout(() => requestReport(), 750);
              })
              .catch((error) =>
                console.error("[voice] TIME_UP closing did not finish.", error),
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
      });
      session.on(voice.AgentSessionEventTypes.SpeechCreated, (event) => {
        if (!completeAfterReply || event.source !== "tool_response") return;
        completeAfterReply = false;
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
        if (
          message.kind === "code" ||
          message.kind === "canvas" ||
          message.kind === "workspace_snapshot"
        ) {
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
