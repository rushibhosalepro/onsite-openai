import {
  AccessToken,
  AgentDispatchClient,
  RoomServiceClient,
} from "livekit-server-sdk";
import { RoundType, MessageRole } from "../../generated/prisma/client";
import { buildHrSkill } from "../agents/skills/hr";
import { buildCodingSkill } from "../agents/skills/coding";
import { buildSystemDesignSkill } from "../agents/skills/systemDesign";
import { RULES } from "../agents/skills/shared";
import { serializeCanvas } from "../agents/systemDesignAgent";
import { config, requireLiveKitConfig } from "../config";
import { ApiError } from "../lib/http";
import { interviewRepository, type RoundContext } from "../repositories/interviewRepository";
import { runCode, type RunResult } from "./codeRunner";

const HR_AGENT_NAME = "onsite-hr";

const interviewerNames: Record<RoundType, string> = {
  hr: "Priya",
  coding: "Mateo",
  system_design: "Dana",
};

const scoringDimensions: Record<RoundType, string[]> = {
  hr: ["communication", "motivation_and_fit", "behavioral_evidence", "self_awareness"],
  coding: ["problem_solving", "correctness", "code_quality", "complexity_analysis", "communication"],
  system_design: ["requirements_gathering", "architecture", "scalability_and_data", "tradeoff_reasoning", "communication"],
};

type VoiceWorkspaceSnapshot =
  | {
      kind: "code";
      language: string;
      code: string;
      problemTitle: string | null;
      problemStatement: string | null;
      lastRun: RunResult | null;
    }
  | { kind: "canvas"; serialized: string }
  | null;

export type VoiceRoundContext = {
  roundId: string;
  roundType: RoundType;
  interviewerName: string;
  candidateName: string;
  company: string;
  problemLoaded: boolean;
  scoringDimensions: string[];
  instructions: string;
  designChallenge?: string;
  initialWorkspace: VoiceWorkspaceSnapshot;
  canvasSnapshot: string;
};

function systemDesignChallenge(context: RoundContext) {
  const roleContext = `${context.interview.targetRole}\n${context.interview.jobDescription}`.toLowerCase();
  if (roleContext.includes("frontend") || roleContext.includes("collaboration"))
    return "Design a Replit-style collaborative coding workspace where multiple developers edit, run, and share a project in real time.";
  if (roleContext.includes("video") || roleContext.includes("media"))
    return "Design a YouTube-style video upload and playback platform that serves a personalized feed to a large audience.";
  if (roleContext.includes("backend") || roleContext.includes("platform"))
    return "Design a LeetCode-style code execution platform that safely runs candidate submissions at scale.";
  return "Design a real-time notification platform that reliably delivers product alerts across web and mobile clients.";
}

async function getActiveVoiceContext(interviewId: string) {
  const context = await interviewRepository.getActiveRoundContext(interviewId);
  if (!context) throw new ApiError(409, "Voice mode is available while an interview round is active.");
  return context;
}

function buildRoundVoiceInstructions(context: RoundContext) {
  const skill =
    context.round.type === RoundType.hr
      ? buildHrSkill(context, false)
      : context.round.type === RoundType.coding
        ? buildCodingSkill(context, false)
        : buildSystemDesignSkill(
            context,
            serializeCanvas((context.workspace?.canvasScene ?? []) as unknown[]),
            false,
          );
  const tools =
    context.round.type === RoundType.coding
      ? context.workspace?.problemStatement
        ? "The coding problem is already visible on screen. Do not call push_problem again or replace the candidate's editor. The candidate's latest work is supplied on each spoken turn in a [CURRENT WORKSPACE] block. Analyze that block directly and name concrete code facts, never claim to fetch or read it. The candidate also has an Excalidraw canvas this round and may sketch their approach, data structures, or an example. Their latest drawing, when non-empty, is supplied on each spoken turn in a [CURRENT DIAGRAM] block. Reference its actual labels and shapes when they explain, and invite them to sketch if it helps. Never say you cannot see the canvas or the drawing. When the candidate says they are done or asks to test, call run_code exactly once and report only its real stdout, stderr, and exit result. If the current workspace says the editor is empty, say exactly: \"Looks like you haven't started yet. Take your time, and let me know when you want me to look.\""
        : "Your available tools are push_problem, run_code, and end_round. Greet the candidate first, then call push_problem to put the full problem statement on screen, then give only a short instruction to read it. The candidate's latest work is supplied on each spoken turn in a [CURRENT WORKSPACE] block. Analyze that block directly and name concrete code facts, never claim to fetch or read it. The candidate also has an Excalidraw canvas this round and may sketch their approach, data structures, or an example. Their latest drawing, when non-empty, is supplied on each spoken turn in a [CURRENT DIAGRAM] block. Reference its actual labels and shapes when they explain, and invite them to sketch if it helps. Never say you cannot see the canvas or the drawing. When the candidate says they are done or asks to test, call run_code exactly once and report only its real stdout, stderr, and exit result. If the current workspace says the editor is empty, say exactly: \"Looks like you haven't started yet. Take your time, and let me know when you want me to look.\""
      : context.round.type === RoundType.system_design
        ? "The candidate's latest diagram is supplied on each spoken turn in a [CURRENT DIAGRAM] block. Reference its actual labels and arrows directly, then ask one focused follow-up. Never claim to fetch, read, or check the diagram. Your only tool is end_round."
        : "Your only available tool is end_round.";
  const roundName =
    context.round.type === RoundType.hr
      ? "HR"
      : context.round.type === RoundType.coding
        ? "Coding"
        : "System Design";
  const assignedDesignChallenge =
    context.round.type === RoundType.system_design
      ? `\n\nSYSTEM DESIGN ASSIGNMENT:\n${systemDesignChallenge(context)}\nState this exact product goal immediately after your introduction. If the introduction is interrupted, state it as the first part of your next response. Start with the product goal, then wait for clarifying questions. Do not discuss the previous Coding canvas or any UI form fields.`
      : "";
  return `${skill}\n\n${RULES}\n\nVOICE_MODE:\nYou are conducting this round by voice in a continuing LiveKit interview. This is a live spoken conversation, so talk like a real interviewer on a call: use contractions, keep sentences short, react like a warm human, and vary your phrasing so you never sound scripted or read from a list. You speak your responses aloud. There is no chat box or send_message tool, but the Coding round does have an on-screen problem, editor, canvas, and Test cases panel. Use push_problem to populate all of them, including sampleTests. Never produce HTML. The running conversation is your memory.

VOICE LIFECYCLE:
INTRO: On your first response only, greet ${context.interview.candidateName} by name, say you are ${interviewerNames[context.round.type]}, and name the ${roundName} round at ${context.interview.company}. For Coding, explain in two short sentences that you will put a problem on screen, want their intuition first, and they can use the canvas before writing code. Never greet or introduce yourself again in this round.
INTERVIEW: Track objectives as covered, in progress, or remaining. Ask only the next real, uncovered objective. A substantive answer, or a confirmation such as "yes", "ok", "I'm done", "that's it", or "looks good", resolves the current point. Acknowledge in only a few words when useful, then immediately ask the next uncovered objective. Never repeat a question, re-request the same confirmation, or use filler transitions.
WRAP-UP: When objectives are complete or the server signals time up, say one short closing line and call end_round with the exact scoring dimensions required above. Do not begin a new topic in wrap-up.

${tools}${assignedDesignChallenge}
Do not claim to call, describe, or promise any unavailable tool. The server decides whether a transition is allowed.`;
}

function roomName(interviewId: string) {
  return `interview-${interviewId}`;
}

export async function issueLiveKitToken(interviewId: string) {
  const context = await getActiveVoiceContext(interviewId);
  const room = roomName(interviewId);
  try {
    const liveKit = requireLiveKitConfig();
    const roomService = new RoomServiceClient(
      liveKit.url,
      liveKit.apiKey,
      liveKit.apiSecret,
    );
    await roomService.createRoom({ name: room });

    const dispatchClient = new AgentDispatchClient(
      liveKit.url,
      liveKit.apiKey,
      liveKit.apiSecret,
    );
    const dispatches = await dispatchClient.listDispatch(room);
    let dispatchCreated = false;
    if (!dispatches.some((dispatch) => dispatch.agentName === HR_AGENT_NAME)) {
      await dispatchClient.createDispatch(room, HR_AGENT_NAME, {
        metadata: JSON.stringify({ interviewId }),
      });
      dispatchCreated = true;
    }

    const token = new AccessToken(liveKit.apiKey, liveKit.apiSecret, {
      identity: `candidate-${interviewId}`,
      name: context.interview.candidateName,
      ttl: "1h",
    });
    token.addGrant({
      roomJoin: true,
      room,
      canPublish: true,
      canSubscribe: true,
    });

    console.info("LiveKit voice room is ready.", {
      interviewId,
      room,
      dispatchCreated,
    });
    return { token: await token.toJwt(), url: liveKit.url, room };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error("Unable to create or dispatch the LiveKit voice room.", {
      interviewId,
      room,
      reason,
    });
    throw new ApiError(502, `Unable to start the LiveKit voice room: ${reason}`);
  }
}

export async function getVoiceContext(interviewId: string): Promise<VoiceRoundContext> {
  const context = await getActiveVoiceContext(interviewId);
  const initialWorkspace: VoiceWorkspaceSnapshot =
    context.round.type === RoundType.coding && context.workspace
      ? {
          kind: "code",
          language: context.workspace.editorLanguage,
          code: context.workspace.editorCode,
          problemTitle: context.workspace.problemTitle,
          problemStatement: context.workspace.problemStatement,
          lastRun: context.workspace.lastRun as RunResult | null,
        }
      : context.round.type === RoundType.system_design && context.workspace
        ? {
            kind: "canvas",
            serialized:
              serializeCanvas((context.workspace.canvasScene ?? []) as unknown[]) ||
              "Canvas is empty.",
          }
        : null;
  return {
    roundId: context.round.id,
    roundType: context.round.type,
    interviewerName: interviewerNames[context.round.type],
    candidateName: context.interview.candidateName,
    company: context.interview.company,
    problemLoaded: Boolean(context.workspace?.problemStatement),
    scoringDimensions: scoringDimensions[context.round.type],
    instructions: buildRoundVoiceInstructions(context),
    ...(context.round.type === RoundType.system_design
      ? { designChallenge: systemDesignChallenge(context) }
      : {}),
    initialWorkspace,
    canvasSnapshot:
      serializeCanvas((context.workspace?.canvasScene ?? []) as unknown[]) ||
      "Canvas is empty.",
  };
}

export async function markVoiceRoundStarted(input: {
  interviewId: string;
  roundId: string;
}) {
  const round = await interviewRepository.markVoiceRoundStarted(input);
  if (!round)
    throw new ApiError(409, "The requested voice round is no longer active.");
  return { roundId: round.id, startedAt: round.startedAt?.toISOString() ?? null };
}

export async function persistVoiceMessage(input: {
  interviewId: string;
  roundId?: string;
  role: "candidate" | "interviewer";
  content: string;
  occurredAt?: Date;
}) {
  const interview = await interviewRepository.get(input.interviewId);
  if (!interview) throw new ApiError(404, "Interview not found.");
  const activeRound = interview.rounds.find((round) => round.status === "active");
  const round = input.roundId
    ? interview.rounds.find((candidate) => candidate.id === input.roundId)
    : activeRound;
  if (!round) throw new ApiError(409, "No matching voice interview round is available.");
  const content = input.content.trim();
  if (!content) throw new ApiError(400, "Voice transcript content is required.");
  const role =
    input.role === "candidate" ? MessageRole.candidate : MessageRole.interviewer;
  return interviewRepository.createVoiceMessageOnce({
    interviewId: input.interviewId,
    roundId: round.id,
    role,
    content,
    createdAt: input.occurredAt,
    dedupeWindowMs: role === MessageRole.interviewer ? 90_000 : 10_000,
  });
}

export async function pushVoiceProblem(input: {
  interviewId: string;
  roundId: string;
  title: string;
  statement: string;
  language: string;
  starterCode: string;
  sampleTests?: unknown[];
}) {
  const context = await getActiveVoiceContext(input.interviewId);
  if (context.round.id !== input.roundId || context.round.type !== RoundType.coding)
    throw new ApiError(409, "A coding problem can only be loaded into the active Coding round.");
  if (context.workspace?.problemStatement) return context.workspace;
  if (!input.title.trim() || !input.statement.trim() || !input.starterCode.trim())
    throw new ApiError(400, "Coding problem title, statement, and starter code are required.");
  if (!["typescript", "javascript", "python"].includes(input.language))
    throw new ApiError(400, "Coding problem language must be TypeScript, JavaScript, or Python.");
  return interviewRepository.updateWorkspace(input.interviewId, {
    problemTitle: input.title,
    problemStatement: input.statement,
    editorLanguage: input.language,
    editorCode: input.starterCode,
    ...(Array.isArray(input.sampleTests) ? { sampleTests: input.sampleTests } : {}),
  });
}

async function getActiveVoiceWorkspace(interviewId: string) {
  const context = await getActiveVoiceContext(interviewId);
  if (!context.workspace) throw new ApiError(500, "Interview workspace is unavailable.");
  return { context, workspace: context.workspace };
}

export type VoiceRunResult = RunResult & { note?: string };

export async function runVoiceCode(input: {
  interviewId: string;
  tests: string;
  code?: string;
  language?: string;
}): Promise<VoiceRunResult> {
  const { workspace } = await getActiveVoiceWorkspace(input.interviewId);
  const tests = input.tests.trim();
  if (!tests) throw new ApiError(400, "Agent test code is required.");
  const code = typeof input.code === "string" ? input.code : workspace.editorCode;
  const language = typeof input.language === "string" ? input.language : workspace.editorLanguage;
  if (!code.trim())
    return {
      ok: false,
      stdout: "",
      stderr: "",
      exitCode: null,
      durationMs: 0,
      note: "editor is empty",
    };
  const result = await runCode(`${code}\n\n${tests}`, language);
  await interviewRepository.updateWorkspace(input.interviewId, { lastRun: result });
  return result;
}

export function requireWorkerSecret(value: string | undefined) {
  if (!config.agentApiSecret || value !== config.agentApiSecret)
    throw new ApiError(401, "Worker authentication is required.");
}
