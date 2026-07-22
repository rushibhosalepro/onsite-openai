"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Component,
  isValidElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import {
  useIsSpeaking,
  useLocalParticipant,
  useRoomContext,
  useTranscriptions,
  useVoiceAssistant,
} from "@livekit/components-react";
import { AgentAudioVisualizerBar } from "@/components/agent-audio-visualizer-bar";
import {
  ConnectionState,
  ParticipantEvent,
  RoomEvent,
  Track,
} from "livekit-client";
import {
  CheckCircle2,
  Code2,
  Copy,
  FlaskConical,
  LoaderCircle,
  MessageSquareText,
  Mic,
  Play,
  Send,
  Timer,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  type Interview,
  type Message,
  type SampleTestResult,
  type Workspace,
} from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { VoiceSession } from "@/components/interview/voice-toggle";

const MonacoEditor = dynamic(() => import("@monaco-editor/react"), {
  ssr: false,
});
const ExcalidrawCanvas = dynamic(
  () => import("@/components/interview/excalidraw-canvas"),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Loading canvas...
      </div>
    ),
  },
);

const roundLabel = (type: string) =>
  type === "hr" ? "HR" : type === "system_design" ? "System design" : "Coding";

const interviewerNameFor = (type: string | undefined) =>
  type === "hr" ? "Priya" : type === "system_design" ? "Dana" : "Mateo";

const workspaceTopic = "onsite.workspace";
const workspaceEncoder = new TextEncoder();

type VoiceWorkspaceUpdate = {
  kind: "workspace_snapshot";
  code?: {
      language: string;
      code: string;
      problemTitle: string | null;
      problemStatement: string | null;
      lastRun: Workspace["lastRun"];
  };
  canvas?: string;
};

type VoiceWorkspaceSyncRequest = { kind: "workspace_sync_request" };

function serializeCanvasForVoice(scene: unknown[]) {
  const elements = scene.filter(
    (item): item is Record<string, unknown> =>
      typeof item === "object" &&
      item !== null &&
      (item as { isDeleted?: unknown }).isDeleted !== true,
  );
  const labels = new Map<string, string>();
  for (const element of elements) {
    const label = [element.text, element.originalText].find(
      (value): value is string =>
        typeof value === "string" && value.trim().length > 0,
    );
    const id = typeof element.id === "string" ? element.id : undefined;
    const containerId =
      typeof element.containerId === "string" ? element.containerId : undefined;
    if (label && id) labels.set(id, label.trim());
    if (label && containerId) labels.set(containerId, label.trim());
  }
  const labelFor = (id: string | undefined) =>
    (id ? labels.get(id) : undefined) ?? "(unlabeled)";
  const bindingId = (binding: unknown) =>
    typeof binding === "object" &&
    binding !== null &&
    typeof (binding as { elementId?: unknown }).elementId === "string"
      ? (binding as { elementId: string }).elementId
      : undefined;
  const shapes = elements
    .filter((element) => element.type !== "arrow" && element.type !== "text")
    .map(
      (element) =>
        `${typeof element.type === "string" ? element.type : "shape"}: ${labelFor(
          typeof element.id === "string" ? element.id : undefined,
        )}`,
    );
  const arrows = elements
    .filter((element) => element.type === "arrow")
    .map(
      (element) =>
        `${labelFor(bindingId(element.startBinding))} -> ${labelFor(bindingId(element.endBinding))}`,
    );
  const standaloneText = elements
    .filter(
      (element) =>
        element.type === "text" && typeof element.containerId !== "string",
    )
    .map(
      (element) =>
        `text: ${labelFor(typeof element.id === "string" ? element.id : undefined)}`,
    );
  return [...shapes, ...arrows, ...standaloneText].join("\n");
}

function sameCanvasScene(left: unknown[], right: unknown[]) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function workspaceUpdateForVoice(
  activeRoundType: "hr" | "coding" | "system_design" | undefined,
  workspace: Workspace | null,
): VoiceWorkspaceUpdate | null {
  if (!workspace) return null;
  const canvas = serializeCanvasForVoice(workspace.canvasScene);
  if (activeRoundType === "coding") {
    return {
      kind: "workspace_snapshot",
      code: {
        language: workspace.editorLanguage,
        code: workspace.editorCode,
        problemTitle: workspace.problemTitle,
        problemStatement: workspace.problemStatement,
        lastRun: workspace.lastRun,
      },
      canvas,
    };
  }
  if (activeRoundType === "system_design")
    return { kind: "workspace_snapshot", canvas };
  return null;
}

function VoiceWorkspacePublisher({
  activeRoundType,
  workspace,
  workspaceRef,
}: {
  activeRoundType?: "hr" | "coding" | "system_design";
  workspace: Workspace;
  workspaceRef: { current: Workspace | null };
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const lastPublishedPayload = useRef<string | null>(null);
  const previousRoundType = useRef(activeRoundType);
  const update = useMemo(
    () => workspaceUpdateForVoice(activeRoundType, workspace),
    [activeRoundType, workspace],
  );

  const publish = useCallback(async (resetDedupe = false) => {
    if (resetDedupe) lastPublishedPayload.current = null;
    const next = workspaceUpdateForVoice(
      activeRoundType,
      workspaceRef.current,
    );
    if (!next || room.state !== ConnectionState.Connected)
      return;
    try {
      const payload = JSON.stringify(next);
      if (lastPublishedPayload.current === payload) return;
      await localParticipant.publishData(
        workspaceEncoder.encode(payload),
        { reliable: true, topic: workspaceTopic },
      );
      lastPublishedPayload.current = payload;
      console.info("[voice] Published combined workspace snapshot.", {
        round: activeRoundType,
        codeLength: next.code?.code.length ?? 0,
        codePreview: next.code?.code.slice(0, 240),
        canvasLength: next.canvas?.length ?? 0,
        canvasPreview: next.canvas?.slice(0, 240),
      });
    } catch (error) {
      console.warn("[voice] Unable to publish workspace update.", error);
    }
  }, [activeRoundType, localParticipant, room, workspaceRef]);

  useEffect(() => {
    const publishCurrentWorkspace = () => void publish(true);
    room.on(RoomEvent.Connected, publishCurrentWorkspace);
    room.on(RoomEvent.ParticipantConnected, publishCurrentWorkspace);
    room.on(RoomEvent.Reconnected, publishCurrentWorkspace);
    if (room.state === ConnectionState.Connected) publishCurrentWorkspace();
    return () => {
      room.off(RoomEvent.Connected, publishCurrentWorkspace);
      room.off(RoomEvent.ParticipantConnected, publishCurrentWorkspace);
      room.off(RoomEvent.Reconnected, publishCurrentWorkspace);
    };
  }, [publish, room]);

  useEffect(() => {
    const handleWorkspaceSyncRequest = (
      payload: Uint8Array,
      _participant: unknown,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic !== workspaceTopic) return;
      try {
        const message = JSON.parse(
          new TextDecoder().decode(payload),
        ) as VoiceWorkspaceSyncRequest;
        if (message.kind !== "workspace_sync_request") return;
        console.info("[voice] Worker requested a full workspace resync.", {
          round: activeRoundType,
        });
        void publish(true);
      } catch {
        // Ignore unrelated room data on this topic.
      }
    };
    room.on(RoomEvent.DataReceived, handleWorkspaceSyncRequest);
    return () => {
      room.off(RoomEvent.DataReceived, handleWorkspaceSyncRequest);
    };
  }, [activeRoundType, publish, room]);

  useEffect(() => {
    if (!update) return;
    const delay = activeRoundType === "coding" ? 750 : 1_000;
    const timer = window.setTimeout(() => void publish(), delay);
    return () => window.clearTimeout(timer);
  }, [publish, update]);

  useEffect(() => {
    if (activeRoundType !== previousRoundType.current) {
      previousRoundType.current = activeRoundType;
      void publish(true);
    }
  }, [activeRoundType, publish]);

  return null;
}

const CanvasWorkspace = memo(
  function CanvasWorkspace({
    initialScene,
    onLiveChange,
    onPersist,
  }: {
    initialScene: unknown[];
    onLiveChange: (scene: unknown[]) => void;
    onPersist: (scene: unknown[]) => void;
  }) {
    const initialData = useRef({
      elements: initialScene.filter(
        (element): element is Record<string, unknown> =>
          typeof element === "object" &&
          element !== null &&
          typeof (element as { id?: unknown }).id === "string" &&
          typeof (element as { type?: unknown }).type === "string",
      ) as never[],
    });
    const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const latestScene = useRef(initialScene);
    const persist = useCallback(
      (elements: readonly unknown[]) => {
        const scene = [...elements];
        if (sameCanvasScene(latestScene.current, scene)) return;
        latestScene.current = scene;
        console.info("[canvas] Local scene changed.", {
          elements: scene.length,
          preview: serializeCanvasForVoice(scene).slice(0, 240),
        });
        onLiveChange(scene);
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => {
          console.info("[canvas] Persisting scene.", {
            elements: scene.length,
            preview: serializeCanvasForVoice(scene).slice(0, 240),
          });
          onPersist(scene);
        }, 500);
      },
      [onLiveChange, onPersist],
    );
    useEffect(
      () => () => {
        if (saveTimer.current) clearTimeout(saveTimer.current);
      },
      [],
    );
    return (
      <ExcalidrawCanvas
        initialData={initialData.current}
        onChange={persist}
        theme="dark"
      />
    );
  },
  (previous, next) =>
    previous.onLiveChange === next.onLiveChange &&
    previous.onPersist === next.onPersist,
);

type CanvasErrorBoundaryProps = {
  children: ReactNode;
  onRetry: () => void;
};

type CanvasErrorBoundaryState = { failed: boolean };

class CanvasErrorBoundary extends Component<
  CanvasErrorBoundaryProps,
  CanvasErrorBoundaryState
> {
  state: CanvasErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): CanvasErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[canvas] Excalidraw failed to render.", { error, info });
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="grid h-full place-items-center gap-3 p-6 text-center text-sm text-muted-foreground">
          <p>The canvas could not load. Your interview can continue normally.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onRetry();
            }}
          >
            Reload canvas
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function InterviewMessage({
  role,
  content,
}: {
  role: "interviewer" | "candidate";
  content: string;
}) {
  return (
    <div
      className={`rounded-lg p-3 text-sm ${
        role === "candidate"
          ? "ml-6 bg-primary text-primary-foreground"
          : "mr-6 bg-muted"
      }`}
    >
      {role === "candidate" ? (
        content
      ) : (
        <ReactMarkdown
          components={{
            code: ({ children, ...props }) => (
              <code
                className="rounded bg-background/70 px-1 py-0.5 font-mono text-xs"
                {...props}
              >
                {children}
              </code>
            ),
            pre: ({ children }) => (
              <pre className="my-2 overflow-x-auto rounded bg-background/70 p-2 text-xs">
                {children}
              </pre>
            ),
            ul: ({ children }) => (
              <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>
            ),
            p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
          }}
        >
          {content}
        </ReactMarkdown>
      )}
    </div>
  );
}

function Transcript({ messages }: { messages: Message[] }) {
  const orderedMessages = messages
    .map((message, index) => ({ message, index }))
    .sort((left, right) => {
      const timestamp =
        new Date(left.message.createdAt).getTime() -
        new Date(right.message.createdAt).getTime();
      return timestamp || left.index - right.index;
    })
    .map(({ message }) => message);

  return (
    <ScrollArea className="min-h-0 flex-1 p-4">
      <div className="space-y-4">
        {orderedMessages.map((item) => (
          <InterviewMessage
            content={item.content}
            key={item.id}
            role={item.role}
          />
        ))}
        {!orderedMessages.length && (
          <p className="text-sm text-muted-foreground">
            Your interviewer is preparing the opening question.
          </p>
        )}
      </div>
    </ScrollArea>
  );
}

function normalizeTranscriptContent(content: string) {
  return content
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function isFinalTranscription(
  stream: ReturnType<typeof useTranscriptions>[number],
) {
  const value = stream.streamInfo.attributes?.["lk.transcription_final"];
  return value === "true";
}

function transcriptSegmentKey(
  stream: ReturnType<typeof useTranscriptions>[number],
) {
  return `${stream.participantInfo.identity}:${stream.streamInfo.attributes?.["lk.segment_id"] ?? stream.streamInfo.id}`;
}

function LiveTranscript({
  savedMessages,
  onTranscriptFinal,
}: {
  savedMessages: Message[];
  onTranscriptFinal: () => void;
}) {
  const { localParticipant } = useLocalParticipant();
  const streams = useTranscriptions();
  const candidateTurnStartedAt = useRef<number[]>([]);
  const refreshedStreamIds = useRef(new Set<string>());
  const [candidateTurnVersion, setCandidateTurnVersion] = useState(0);
  const [candidateTimestampByStream, setCandidateTimestampByStream] = useState<
    Record<string, number>
  >({});
  const visibleStreams = useMemo(() => {
    const streamsBySegment = new Map<string, (typeof streams)[number]>();
    for (const stream of streams) {
      if (!stream.text.trim()) continue;
      const key = transcriptSegmentKey(stream);
      const current = streamsBySegment.get(key);
      if (
        !current ||
        isFinalTranscription(stream) ||
        stream.text.length >= current.text.length
      ) {
        streamsBySegment.set(key, stream);
      }
    }
    return [...streamsBySegment.values()];
  }, [streams]);

  useEffect(() => {
    let activeTurnStartedAt: number | null = null;
    const onSpeakingChanged = (speaking: boolean) => {
      if (speaking) {
        activeTurnStartedAt ??= Date.now();
      } else if (activeTurnStartedAt !== null) {
        candidateTurnStartedAt.current.push(activeTurnStartedAt);
        activeTurnStartedAt = null;
        setCandidateTurnVersion((current) => current + 1);
      }
    };

    localParticipant.on(ParticipantEvent.IsSpeakingChanged, onSpeakingChanged);
    if (localParticipant.isSpeaking) onSpeakingChanged(true);
    return () => {
      localParticipant.off(
        ParticipantEvent.IsSpeakingChanged,
        onSpeakingChanged,
      );
    };
  }, [localParticipant]);

  useEffect(() => {
    const candidateStreams = visibleStreams.filter(
      (stream) => stream.participantInfo.identity === localParticipant.identity,
    );
    setCandidateTimestampByStream((current) => {
      const next = { ...current };
      let changed = false;
      for (const stream of candidateStreams) {
        if (next[stream.streamInfo.id] !== undefined) continue;
        const startedAt = candidateTurnStartedAt.current.shift();
        if (startedAt === undefined) continue;
        next[stream.streamInfo.id] = startedAt;
        changed = true;
      }
      return changed ? next : current;
    });
  }, [candidateTurnVersion, localParticipant.identity, visibleStreams]);

  useEffect(() => {
    const newCompletedStream = visibleStreams.some((stream) => {
      if (
        !stream.text.trim() ||
        refreshedStreamIds.current.has(stream.streamInfo.id)
      )
        return false;
      if (!isFinalTranscription(stream)) return false;
      refreshedStreamIds.current.add(stream.streamInfo.id);
      return true;
    });
    if (!newCompletedStream) return;
    const timer = window.setTimeout(onTranscriptFinal, 600);
    return () => window.clearTimeout(timer);
  }, [onTranscriptFinal, visibleStreams]);

  const liveMessages: Message[] = visibleStreams.map((stream) => {
    const role =
      stream.participantInfo.identity === localParticipant.identity
        ? "candidate"
        : "interviewer";
    const timestamp =
      role === "candidate"
        ? (candidateTimestampByStream[stream.streamInfo.id] ??
          stream.streamInfo.timestamp)
        : stream.streamInfo.timestamp;
    return {
      id: stream.streamInfo.id,
      role,
      content: stream.text,
      createdAt: new Date(timestamp).toISOString(),
    };
  });

  const savedByContent = new Map<string, Message[]>();
  for (const message of savedMessages) {
    const key = `${message.role}:${normalizeTranscriptContent(message.content)}`;
    const matches = savedByContent.get(key) ?? [];
    matches.push(message);
    savedByContent.set(key, matches);
  }
  const mergedMessages = liveMessages.map((message) => {
    const key = `${message.role}:${normalizeTranscriptContent(message.content)}`;
    const persisted = savedByContent.get(key)?.shift();
    return persisted ? { ...message, createdAt: persisted.createdAt } : message;
  });
  for (const remaining of savedByContent.values())
    mergedMessages.push(...remaining);

  const mostRecentByContent = new Map<string, number>();
  const dedupedMessages = mergedMessages.filter((message) => {
    const key = `${message.role}:${normalizeTranscriptContent(message.content)}`;
    const timestamp = new Date(message.createdAt).getTime();
    const previousTimestamp = mostRecentByContent.get(key);
    const windowMs = message.role === "interviewer" ? 90_000 : 10_000;
    if (
      previousTimestamp !== undefined &&
      Math.abs(timestamp - previousTimestamp) < windowMs
    )
      return false;
    mostRecentByContent.set(key, timestamp);
    return true;
  });

  return <Transcript messages={dedupedMessages} />;
}

function VoiceStage({
  interviewerName,
  compact = false,
}: {
  interviewerName: string;
  compact?: boolean;
}) {
  const { audioTrack, state } = useVoiceAssistant();
  const { localParticipant, microphoneTrack } = useLocalParticipant();
  const candidateIsSpeaking = useIsSpeaking(localParticipant);
  const interviewerIsSpeaking = state === "speaking";
  const interviewerActive = interviewerIsSpeaking && !candidateIsSpeaking;
  const candidateActive = candidateIsSpeaking;
  const candidateTrackRef = microphoneTrack
    ? {
        participant: localParticipant,
        publication: microphoneTrack,
        source: Track.Source.Microphone,
      }
    : undefined;
  const status =
    state === "speaking"
      ? "Speaking"
      : state === "connecting"
        ? "Connecting"
        : "Listening";
  const interviewerStatusDot =
    state === "speaking"
      ? "bg-violet-400 motion-safe:animate-pulse"
      : state === "connecting"
        ? "bg-violet-300"
        : "bg-white/40";
  const stageClass = compact
    ? "flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center gap-3"
    : "flex h-full min-h-0 w-full flex-1 flex-row items-center justify-center gap-6";
  const interviewerFlex = "h-80 w-80";
  const candidateFlex = "h-80 w-80";

  return (
    <section
      className={
        compact
          ? "flex h-full min-h-0 w-full shrink-0 flex-col border-b p-3 lg:w-[26%] lg:border-r lg:border-b-0"
          : "flex h-full min-h-0 flex-1 flex-col p-6 lg:px-10 lg:py-8"
      }
    >
      <div className={stageClass}>
        <div className="relative shrink-0">
          <div
            className={`relative flex min-w-0 flex-col overflow-hidden rounded-3xl bg-gradient-to-b from-[#1a1c20] to-[#090a0d] transition-all ${interviewerFlex} ${
              interviewerActive
                ? "ring-2 ring-violet-400 [box-shadow:0_0_34px_rgb(167_139_250_/_0.35)]"
                : "ring-1 ring-white/10"
            }`}
            aria-label="Interviewer voice activity"
            role="img"
          >
            <span className="absolute left-3 top-3 z-10 rounded-full bg-white/95 px-3 py-1 text-xs font-medium text-neutral-900 shadow-sm">
              {interviewerName}
            </span>
            <span className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-full bg-white/10 text-white backdrop-blur">
              <Mic className="size-4" aria-label="Interviewer microphone" />
            </span>

            <div className="flex min-h-0 flex-1 items-center justify-center px-4 pb-14 pt-11">
              <AgentAudioVisualizerBar
                size="lg"
                state={state}
                barCount={5}
                audioTrack={audioTrack}
                className="h-24 text-violet-300"
              />
            </div>

            <div className="absolute inset-x-3 bottom-3 z-10 flex">
              <span
                className="flex w-fit items-center gap-1.5 rounded-full bg-black/45 px-3 py-1 text-xs font-medium text-white/90 backdrop-blur"
                aria-live="polite"
              >
                <span className={`size-2 rounded-full ${interviewerStatusDot}`} />
                {status}
              </span>
            </div>
          </div>
        </div>

        <div
            className={`relative flex min-w-0 flex-col items-center justify-center overflow-hidden rounded-3xl bg-gradient-to-b from-[#1a1c20] to-[#090a0d] px-4 pb-10 pt-10 transition-all ${candidateFlex} ${
              candidateActive
              ? "ring-2 ring-violet-400 [box-shadow:0_0_26px_rgb(167_139_250_/_0.3)]"
              : "opacity-85 ring-1 ring-white/10"
          }`}
          aria-label="Candidate voice activity"
          role="img"
        >
          <span className="absolute left-3 top-3 z-10 rounded-full bg-white/95 px-3 py-1 text-xs font-medium text-neutral-900 shadow-sm">
            You
          </span>
          <span className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-full bg-white/10 text-white backdrop-blur">
            <Mic className="size-4" aria-label="Your microphone" />
          </span>

          <AgentAudioVisualizerBar
            size="lg"
            state={candidateActive ? "speaking" : "listening"}
            barCount={5}
            audioTrack={candidateTrackRef}
            className="h-24 text-white"
          />

          <span className="absolute inset-x-3 bottom-3 z-10 flex w-fit items-center gap-1.5 rounded-full bg-black/45 px-3 py-1 text-xs font-medium text-white/90 backdrop-blur">
            <span
              className={`size-2 rounded-full ${candidateActive ? "bg-violet-400 motion-safe:animate-pulse" : "bg-white/40"}`}
            />
            {candidateActive ? "Speaking" : "Listening"}
          </span>
        </div>
      </div>
    </section>
  );
}

function CodingProblemTab({
  title,
  statement,
}: {
  title: string;
  statement: string;
}) {
  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border">
      <div className="border-b px-4 py-3">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Problem
        </p>
        <h2 className="mt-1 text-base font-semibold">{title}</h2>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="max-w-none space-y-3 p-4 text-sm leading-6">
          <ReactMarkdown
            components={{
              h1: ({ children }) => (
                <h3 className="text-lg font-semibold">{children}</h3>
              ),
              h2: ({ children }) => (
                <h3 className="mt-5 text-base font-semibold">{children}</h3>
              ),
              h3: ({ children }) => (
                <h4 className="mt-4 font-medium">{children}</h4>
              ),
              p: ({ children }) => <p className="mt-2">{children}</p>,
              ul: ({ children }) => (
                <ul className="mt-2 list-disc space-y-1 pl-5">{children}</ul>
              ),
              ol: ({ children }) => (
                <ol className="mt-2 list-decimal space-y-1 pl-5">{children}</ol>
              ),
              code: ({ children, ...props }) => (
                <code
                  className="rounded bg-muted px-1 py-0.5 font-mono text-xs"
                  {...props}
                >
                  {children}
                </code>
              ),
              pre: ({ children }) => <CopyableCodeBlock>{children}</CopyableCodeBlock>,
            }}
          >
            {statement}
          </ReactMarkdown>
        </div>
      </ScrollArea>
    </section>
  );
}

function codeBlockText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }

  if (Array.isArray(node)) {
    return node.map(codeBlockText).join("");
  }

  if (isValidElement<{ children?: ReactNode }>(node)) {
    return codeBlockText(node.props.children);
  }

  return "";
}

function CopyableCodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = codeBlockText(children).trimEnd();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("Could not copy the example");
    }
  };

  return (
    <div className="relative mt-3 overflow-hidden rounded-md border bg-muted/50">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="absolute right-2 top-2 h-7 gap-1.5 bg-background/80 px-2 text-xs shadow-sm hover:bg-background"
        onClick={copy}
      >
        <Copy className="size-3" />
        {copied ? "Copied" : "Copy"}
      </Button>
      <pre className="overflow-x-auto p-4 pr-20 font-mono text-xs leading-5">
        {children}
      </pre>
    </div>
  );
}

function TestCasesPanel({
  busy,
  onRunTests,
  results,
  tests,
}: {
  busy: boolean;
  onRunTests: () => void;
  results: SampleTestResult[] | null;
  tests: NonNullable<Workspace["sampleTests"]>;
}) {
  const passedCount = results?.filter((result) => result.passed).length ?? 0;
  return (
    <div className="flex max-h-56 flex-col overflow-hidden rounded-md border">
      <div className="flex shrink-0 items-center justify-between border-b bg-muted/40 px-3 py-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Test cases
        </p>
        <div className="flex items-center gap-3">
          {results && (
            <span
              className={`text-xs font-medium ${
                passedCount === results.length
                  ? "text-emerald-600"
                  : "text-red-500"
              }`}
            >
              {passedCount}/{results.length} passed
            </span>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={onRunTests}
            disabled={busy}
          >
            <FlaskConical className="size-4" />
            Run tests
          </Button>
        </div>
      </div>
      <div className="min-h-0 divide-y overflow-y-auto">
        {tests.map((test, index) => {
          const result =
            results?.find((item) => item.name === test.name) ??
            results?.[index];
          return (
            <div key={`${test.name}-${index}`} className="px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                {result ? (
                  result.passed ? (
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircle className="size-4 shrink-0 text-red-500" />
                  )
                ) : (
                  <FlaskConical className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="font-medium">{test.name}</span>
              </div>
              <dl className="mt-1 grid gap-x-3 gap-y-0.5 pl-6 font-mono text-[11px] text-muted-foreground sm:grid-cols-[auto_1fr]">
                <dt>Input</dt>
                <dd className="break-all">{test.input}</dd>
                <dt>Expected</dt>
                <dd className="break-all">{test.expectedOutput}</dd>
                {result && !result.passed && (
                  <>
                    <dt className="text-red-500">Got</dt>
                    <dd className="break-all text-red-500">
                      {result.error ?? (result.actualOutput || "(no output)")}
                    </dd>
                  </>
                )}
              </dl>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WorkspacePanel({
  activeRoundType,
  busy,
  onCanvasLiveChange,
  onCanvasChange,
  onCodeChange,
  onRun,
  onRunTests,
  testResults,
  workspace,
}: {
  activeRoundType: string;
  busy: boolean;
  onCanvasLiveChange: (canvasScene: unknown[]) => void;
  onCanvasChange: (canvasScene: unknown[]) => void;
  onCodeChange: (editorCode: string) => void;
  onRun: () => void;
  onRunTests: () => void;
  testResults: SampleTestResult[] | null;
  workspace: Workspace;
}) {
  const [canvasInstance, setCanvasInstance] = useState(0);
  const canvasScene = Array.isArray(workspace.canvasScene)
    ? workspace.canvasScene
    : [];
  const [selectedTab, setSelectedTab] = useState(
    activeRoundType === "coding"
      ? "problem"
      : activeRoundType === "system_design"
        ? "canvas"
        : "code",
  );

  useEffect(() => {
    setSelectedTab(
      activeRoundType === "coding"
        ? "problem"
        : activeRoundType === "system_design"
          ? "canvas"
          : "code",
    );
  }, [activeRoundType]);

  return (
    <section className="min-w-0 flex-1 p-4">
      <Tabs
        value={selectedTab}
        onValueChange={setSelectedTab}
        className="flex h-full flex-col"
      >
        <TabsList className="w-fit">
          {activeRoundType === "coding" && (
            <TabsTrigger value="problem">Problem</TabsTrigger>
          )}
          <TabsTrigger value="code">
            <Code2 className="mr-2 size-4" />
            Code
          </TabsTrigger>
          <TabsTrigger value="canvas">
            <Workflow className="mr-2 size-4" />
            Canvas
          </TabsTrigger>
        </TabsList>
        {activeRoundType === "coding" && (
          <TabsContent value="problem" className="min-h-0 flex-1">
            {workspace.problemTitle && workspace.problemStatement ? (
              <CodingProblemTab
                title={workspace.problemTitle}
                statement={workspace.problemStatement}
              />
            ) : (
              <div className="grid h-full place-items-center rounded-md border text-sm text-muted-foreground">
                Mateo is preparing your problem.
              </div>
            )}
          </TabsContent>
        )}
        <TabsContent value="code" className="min-h-0 flex-1">
          <div className="flex h-full flex-col gap-3">
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
              <MonacoEditor
                height="100%"
                language={workspace.editorLanguage}
                theme="vs-dark"
                value={workspace.editorCode}
                onChange={(value) => onCodeChange(value ?? "")}
                options={{ minimap: { enabled: false }, fontSize: 14 }}
              />
            </div>
            <div className="flex items-center gap-3">
              <Button onClick={onRun} disabled={busy}>
                <Play className="size-4" />
                Run
              </Button>
              {workspace.lastRun && (
                <pre className="max-h-24 flex-1 overflow-auto rounded-md bg-muted p-3 text-xs">
                  {workspace.lastRun.stdout ||
                    workspace.lastRun.stderr ||
                    "No output"}
                </pre>
              )}
            </div>
            {activeRoundType === "coding" &&
              !!workspace.sampleTests?.length && (
                <TestCasesPanel
                  busy={busy}
                  onRunTests={onRunTests}
                  results={testResults}
                  tests={workspace.sampleTests}
                />
              )}
          </div>
        </TabsContent>
        <TabsContent value="canvas" className="min-h-0 flex-1">
          <div className="h-full overflow-hidden rounded-md border">
            <CanvasErrorBoundary
              key={`${activeRoundType}-${canvasInstance}`}
              onRetry={() => setCanvasInstance((current) => current + 1)}
            >
              <CanvasWorkspace
                initialScene={canvasScene}
                onLiveChange={onCanvasLiveChange}
                onPersist={onCanvasChange}
              />
            </CanvasErrorBoundary>
          </div>
        </TabsContent>
      </Tabs>
    </section>
  );
}

export function InterviewShell({ interviewId }: { interviewId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [interview, setInterview] = useState<Interview | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [testResults, setTestResults] = useState<SampleTestResult[] | null>(
    null,
  );
  const [seconds, setSeconds] = useState(0);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const workspaceRef = useRef<Workspace | null>(null);
  const codeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingWorkspaceUpdate = useRef<Partial<Workspace>>({});
  const localWorkspaceOverlay = useRef<Partial<Workspace>>({});
  const workspaceSnapshotVersion = useRef(0);
  const workspaceWriteChain = useRef<Promise<void>>(Promise.resolve());
  const activeRound = interview?.rounds.find(
    (round) => round.status === "active",
  );
  const nextRound = interview?.rounds.find(
    (round) => round.status === "pending",
  );
  const voiceRequested = searchParams.get("voice") === "1";

  const applyServerWorkspace = useCallback(
    (serverWorkspace: Workspace | null) => {
      workspaceSnapshotVersion.current += 1;
      const nextWorkspace = serverWorkspace
        ? { ...serverWorkspace, ...localWorkspaceOverlay.current }
        : null;
      workspaceRef.current = nextWorkspace;
      setWorkspace(nextWorkspace);
    },
    [],
  );

  const refreshInterview = useCallback(
    (showError = false) => {
      const requestedWorkspaceVersion = workspaceSnapshotVersion.current;
      void api
        .getInterview(interviewId, { voice: voiceRequested })
        .then((data) => {
          setInterview(data);
          if (workspaceSnapshotVersion.current === requestedWorkspaceVersion) {
            applyServerWorkspace(data.workspace);
          }
        })
        .catch((error) => {
          if (showError) toast.error(error.message);
        });
    },
    [applyServerWorkspace, interviewId, voiceRequested],
  );

  useEffect(() => {
    refreshInterview(true);
  }, [refreshInterview]);

  useEffect(() => {
    const round = activeRound;
    const startedAt = round?.startedAt;
    if (!round || !startedAt) return;
    const update = () =>
      setSeconds(
        Math.max(
          0,
          round.plannedMinutes * 60 -
            Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000),
        ),
      );
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [activeRound]);

  useEffect(() => {
    const startedAt = activeRound?.startedAt;
    if (!activeRound) return;
    const intervalMs = voiceRequested && !startedAt ? 2_000 : 15_000;
    const pollTimer = window.setInterval(refreshInterview, intervalMs);
    return () => window.clearInterval(pollTimer);
  }, [
    activeRound?.id,
    activeRound?.startedAt,
    refreshInterview,
    voiceRequested,
  ]);

  const countdown = useMemo(
    () =>
      `${Math.floor(seconds / 60)
        .toString()
        .padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`,
    [seconds],
  );

  const queueWorkspaceWrite = useCallback(
    (update: Partial<Workspace>) => {
      workspaceWriteChain.current = workspaceWriteChain.current
        .catch(() => undefined)
        .then(async () => {
          const savedWorkspace = await api.saveWorkspace(interviewId, update);
          for (const key of Object.keys(update) as Array<keyof Workspace>) {
            if (
              JSON.stringify(localWorkspaceOverlay.current[key]) ===
              JSON.stringify(update[key])
            ) {
              delete localWorkspaceOverlay.current[key];
            }
          }
          applyServerWorkspace(savedWorkspace);
        });
      return workspaceWriteChain.current.catch((error) => {
        toast.error(
          error instanceof Error ? error.message : "Unable to save workspace",
        );
        throw error;
      });
    },
    [applyServerWorkspace, interviewId],
  );

  const flushCodeWorkspace = useCallback(async () => {
    if (codeSaveTimer.current) {
      clearTimeout(codeSaveTimer.current);
      codeSaveTimer.current = null;
    }
    const update = pendingWorkspaceUpdate.current;
    pendingWorkspaceUpdate.current = {};
    if (Object.keys(update).length) await queueWorkspaceWrite(update);
  }, [queueWorkspaceWrite]);

  const syncWorkspace = useCallback(
    (update: Partial<Workspace>) => {
      workspaceSnapshotVersion.current += 1;
      localWorkspaceOverlay.current = {
        ...localWorkspaceOverlay.current,
        ...update,
      };
      const currentWorkspace = workspaceRef.current;
      if (currentWorkspace) {
        const nextWorkspace = { ...currentWorkspace, ...update };
        workspaceRef.current = nextWorkspace;
        setWorkspace(nextWorkspace);
      }
      pendingWorkspaceUpdate.current = {
        ...pendingWorkspaceUpdate.current,
        ...update,
      };
      if (codeSaveTimer.current) clearTimeout(codeSaveTimer.current);
      codeSaveTimer.current = setTimeout(() => {
        void flushCodeWorkspace();
      }, 500);
    },
    [flushCodeWorkspace],
  );

  const handleCodeChange = useCallback(
    (editorCode: string) => {
      console.info("[workspace] Monaco code changed.", {
        length: editorCode.length,
      });
      syncWorkspace({ editorCode });
    },
    [syncWorkspace],
  );
  const handleCanvasChange = useCallback(
    (canvasScene: unknown[]) => syncWorkspace({ canvasScene }),
    [syncWorkspace],
  );
  const handleCanvasLiveChange = useCallback((canvasScene: unknown[]) => {
    workspaceSnapshotVersion.current += 1;
    localWorkspaceOverlay.current = {
      ...localWorkspaceOverlay.current,
      canvasScene,
    };
    const currentWorkspace = workspaceRef.current;
    if (
      !currentWorkspace ||
      sameCanvasScene(currentWorkspace.canvasScene, canvasScene)
    )
      return;
    const nextWorkspace = { ...currentWorkspace, canvasScene };
    workspaceRef.current = nextWorkspace;
    setWorkspace(nextWorkspace);
  }, []);

  useEffect(
    () => () => {
      if (codeSaveTimer.current) clearTimeout(codeSaveTimer.current);
    },
    [],
  );

  const send = async () => {
    if (!message.trim() || busy) return;
    setBusy(true);
    try {
      await flushCodeWorkspace();
      const result = await api.sendMessage(interviewId, message.trim());
      setInterview((current) =>
        current
          ? { ...current, messages: result.messages, rounds: result.rounds }
          : current,
      );
      applyServerWorkspace(result.workspace);
      setMessage("");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to send message",
      );
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!workspace || busy) return;
    setBusy(true);
    try {
      await flushCodeWorkspace();
      const lastRun = await api.runCode(
        interviewId,
        workspace.editorCode,
        workspace.editorLanguage,
      );
      setWorkspace((current) => (current ? { ...current, lastRun } : current));
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to run code",
      );
    } finally {
      setBusy(false);
    }
  };

  const runTests = async () => {
    if (!workspace || busy) return;
    setBusy(true);
    try {
      await flushCodeWorkspace();
      const { results } = await api.runTests(
        interviewId,
        workspace.editorCode,
        workspace.editorLanguage,
      );
      setTestResults(results);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to run test cases",
      );
    } finally {
      setBusy(false);
    }
  };

  const problemTitle = workspace?.problemTitle;
  useEffect(() => {
    setTestResults(null);
  }, [problemTitle]);

  const finish = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.finishInterview(interviewId);
      router.push(`/interview/${interviewId}/report`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to finish interview",
      );
    } finally {
      setBusy(false);
    }
  };

  if (!interview || !workspace) {
    return (
      <div className="grid h-screen place-items-center">
        <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const workspaceVisible =
    activeRound?.type === "coding" || activeRound?.type === "system_design";
  return (
    <VoiceSession
      interviewId={interviewId}
      disabled={!activeRound || busy}
      autoStart={voiceRequested}
      activeRoundType={activeRound?.type}
      onRoundChanged={refreshInterview}
    >
      {({
        connected: voiceConnected,
        controls,
        reviewControl,
        startControl,
      }) => (
        <main className="flex h-screen min-h-0 flex-col bg-[#07080a] text-white">
          <nav className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#090a0d] px-4 text-sm">
            <div className="min-w-0 truncate font-medium">
              {interview.targetRole} @ {interview.company}
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              <Badge className="border border-cyan-200/20 bg-cyan-200/10 text-cyan-100 hover:bg-cyan-200/10" variant="secondary">
                {activeRound ? roundLabel(activeRound.type) : "Complete"}
              </Badge>
              <span className="hidden items-center gap-1 text-white/55 sm:flex">
                <Timer className="size-3.5" />
                {voiceRequested && !activeRound?.startedAt
                  ? "Starting..."
                  : countdown}
              </span>
              <span className="hidden text-white/55 lg:inline">
                Next: {nextRound ? roundLabel(nextRound.type) : "Report"}
              </span>
              {voiceConnected ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setTranscriptOpen((current) => !current)}
                  >
                    <MessageSquareText className="size-4" />
                    <span className="hidden sm:inline">Transcript</span>
                  </Button>
                  {reviewControl}
                  {controls}
                </>
              ) : (
                startControl
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void finish()}
                disabled={busy}
              >
                <span className="hidden sm:inline">Finish interview</span>
                <span className="sm:hidden">Finish</span>
              </Button>
            </div>
          </nav>

          {voiceConnected ? (
            <div className="relative flex min-h-0 flex-1">
              <VoiceWorkspacePublisher
                activeRoundType={activeRound?.type}
                workspace={workspace}
                workspaceRef={workspaceRef}
              />
              {transcriptOpen && (
                <aside className="absolute inset-y-3 left-3 z-10 flex w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-lg border border-white/10 bg-[#0b0d10] shadow-lg shadow-black/40">
                  <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
                    <p className="text-sm font-medium">Transcript</p>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setTranscriptOpen(false)}
                      aria-label="Close transcript"
                      className="size-8 p-0"
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                  <LiveTranscript
                    savedMessages={interview.messages}
                    onTranscriptFinal={() => refreshInterview()}
                  />
                </aside>
              )}
              <div
                className={`flex min-h-0 flex-1 ${workspaceVisible ? "flex-col lg:flex-row" : ""}`}
              >
                <VoiceStage
                  interviewerName={interviewerNameFor(activeRound?.type)}
                  compact={workspaceVisible}
                />
                {workspaceVisible && (
                  <WorkspacePanel
                    activeRoundType={activeRound?.type ?? "coding"}
                    busy={busy}
                    onCanvasChange={handleCanvasChange}
                    onCanvasLiveChange={handleCanvasLiveChange}
                    onCodeChange={handleCodeChange}
                    onRun={() => void run()}
                    onRunTests={() => void runTests()}
                    testResults={testResults}
                    workspace={workspace}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1">
              <section className="flex w-[30%] min-w-80 max-w-[30%] flex-col border-r">
                <Transcript messages={interview.messages} />
                <div className="border-t p-3">
                  <Textarea
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                    placeholder="Write your answer"
                    className="min-h-24"
                  />
                  <Button
                    className="mt-2 w-full"
                    onClick={() => void send()}
                    disabled={busy || !message.trim()}
                  >
                    <Send className="size-4" />
                    Send
                  </Button>
                </div>
              </section>
              <WorkspacePanel
                activeRoundType={activeRound?.type ?? "coding"}
                busy={busy}
                onCanvasChange={handleCanvasChange}
                onCanvasLiveChange={handleCanvasLiveChange}
                onCodeChange={handleCodeChange}
                onRun={() => void run()}
                onRunTests={() => void runTests()}
                testResults={testResults}
                workspace={workspace}
              />
            </div>
          )}
        </main>
      )}
    </VoiceSession>
  );
}
