"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  BarVisualizer,
  useLocalParticipant,
  useRoomContext,
  useTranscriptions,
  useVoiceAssistant,
} from "@livekit/components-react";
import { ConnectionState, ParticipantEvent, RoomEvent } from "livekit-client";
import {
  Code2,
  LoaderCircle,
  MessageSquareText,
  Play,
  Send,
  Timer,
  Workflow,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api, type Interview, type Message, type Workspace } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { VoiceSession } from "@/components/interview/voice-toggle";

const MonacoEditor = dynamic(() => import("@monaco-editor/react"), {
  ssr: false,
});
const Excalidraw = dynamic(
  () => import("@excalidraw/excalidraw").then((module) => module.Excalidraw),
  { ssr: false },
);

const roundLabel = (type: string) =>
  type === "hr" ? "HR" : type === "system_design" ? "System design" : "Coding";

const workspaceTopic = "onsite.workspace";
const workspaceEncoder = new TextEncoder();

type VoiceWorkspaceUpdate =
  | {
      kind: "code";
      language: string;
      code: string;
      problemTitle: string | null;
      problemStatement: string | null;
      lastRun: Workspace["lastRun"];
    }
  | { kind: "canvas"; serialized: string };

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
  return [...shapes, ...arrows].join("\n");
}

function sameCanvasScene(left: unknown[], right: unknown[]) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function VoiceWorkspacePublisher({
  activeRoundType,
  workspace,
}: {
  activeRoundType?: "hr" | "coding" | "system_design";
  workspace: Workspace;
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const previousRoundType = useRef(activeRoundType);
  const previousProblemStatement = useRef(workspace.problemStatement);

  const update = useMemo<VoiceWorkspaceUpdate | null>(() => {
    if (activeRoundType === "coding") {
      return {
        kind: "code",
        language: workspace.editorLanguage,
        code: workspace.editorCode,
        problemTitle: workspace.problemTitle,
        problemStatement: workspace.problemStatement,
        lastRun: workspace.lastRun,
      };
    }
    if (activeRoundType === "system_design") {
      return {
        kind: "canvas",
        serialized: serializeCanvasForVoice(workspace.canvasScene),
      };
    }
    return null;
  }, [activeRoundType, workspace]);

  const publish = useCallback(
    async (next: VoiceWorkspaceUpdate | null = update) => {
      if (!next || room.state !== ConnectionState.Connected) return;
      try {
        await localParticipant.publishData(
          workspaceEncoder.encode(JSON.stringify(next)),
          { reliable: true, topic: workspaceTopic },
        );
        console.info("[voice] Published workspace update.", {
          kind: next.kind,
          length: next.kind === "code" ? next.code.length : next.serialized.length,
        });
      } catch (error) {
        console.warn("[voice] Unable to publish workspace update.", error);
      }
    },
    [localParticipant, room.state, update],
  );

  useEffect(() => {
    const publishCurrentWorkspace = () => void publish();
    room.on(RoomEvent.Connected, publishCurrentWorkspace);
    if (room.state === ConnectionState.Connected) publishCurrentWorkspace();
    return () => {
      room.off(RoomEvent.Connected, publishCurrentWorkspace);
    };
  }, [publish, room]);

  useEffect(() => {
    if (!update) return;
    const delay = update.kind === "code" ? 750 : 1_000;
    const timer = window.setTimeout(() => void publish(update), delay);
    return () => window.clearTimeout(timer);
  }, [publish, update]);

  useEffect(() => {
    if (
      activeRoundType === "coding" &&
      workspace.problemStatement &&
      workspace.problemStatement !== previousProblemStatement.current
    ) {
      void publish();
    }
    previousProblemStatement.current = workspace.problemStatement;
  }, [activeRoundType, publish, workspace.problemStatement]);

  useEffect(() => {
    if (activeRoundType !== previousRoundType.current) {
      previousRoundType.current = activeRoundType;
      void publish();
    }
  }, [activeRoundType, publish]);

  return null;
}

function CanvasWorkspace({
  initialScene,
  onLiveChange,
  onPersist,
}: {
  initialScene: unknown[];
  onLiveChange: (scene: unknown[]) => void;
  onPersist: (scene: unknown[]) => void;
}) {
  const initialData = useRef({ elements: initialScene as never[] });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestScene = useRef(initialScene);
  const persist = useCallback(
    (elements: readonly unknown[]) => {
      const scene = [...elements];
      if (sameCanvasScene(latestScene.current, scene)) return;
      latestScene.current = scene;
      onLiveChange(scene);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => onPersist(scene), 500);
    },
    [onLiveChange, onPersist],
  );
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (!sameCanvasScene(latestScene.current, initialScene)) {
      latestScene.current = initialScene;
    }
  }, [initialScene]);
  return <Excalidraw initialData={initialData.current} onChange={persist} />;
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
      localParticipant.off(ParticipantEvent.IsSpeakingChanged, onSpeakingChanged);
    };
  }, [localParticipant]);

  useEffect(() => {
    const candidateStreams = streams.filter(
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
  }, [candidateTurnVersion, localParticipant.identity, streams]);

  useEffect(() => {
    const newCompletedStream = streams.some((stream) => {
      if (!stream.text.trim() || refreshedStreamIds.current.has(stream.streamInfo.id))
        return false;
      const isFinal =
        stream.streamInfo.attributes?.["lk.transcription_final"] === "true";
      if (!isFinal) return false;
      refreshedStreamIds.current.add(stream.streamInfo.id);
      return true;
    });
    if (!newCompletedStream) return;
    const timer = window.setTimeout(onTranscriptFinal, 600);
    return () => window.clearTimeout(timer);
  }, [onTranscriptFinal, streams]);

  const liveMessages: Message[] = streams.filter((stream) => stream.text.trim()).map((stream) => {
    const role =
      stream.participantInfo.identity === localParticipant.identity
        ? "candidate"
        : "interviewer";
    const timestamp =
      role === "candidate"
        ? candidateTimestampByStream[stream.streamInfo.id] ?? stream.streamInfo.timestamp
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
    const key = `${message.role}:${message.content.trim().replace(/\s+/g, " ")}`;
    const matches = savedByContent.get(key) ?? [];
    matches.push(message);
    savedByContent.set(key, matches);
  }
  const mergedMessages = liveMessages.map((message) => {
    const key = `${message.role}:${message.content.trim().replace(/\s+/g, " ")}`;
    const persisted = savedByContent.get(key)?.shift();
    return persisted ? { ...message, createdAt: persisted.createdAt } : message;
  });
  for (const remaining of savedByContent.values()) mergedMessages.push(...remaining);

  return <Transcript messages={mergedMessages} />;
}

function VoiceStage({
  interviewerName,
  round,
  compact = false,
}: {
  interviewerName: string;
  round: string;
  compact?: boolean;
}) {
  const { audioTrack, state } = useVoiceAssistant();
  const status =
    state === "speaking"
      ? "Speaking"
      : state === "connecting"
        ? "Connecting"
        : "Listening";

  return (
    <section
      className={
        compact
          ? "flex w-full shrink-0 flex-col items-center justify-center border-b p-4 text-center lg:w-[26%] lg:border-r lg:border-b-0"
          : "flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center lg:p-10"
      }
    >
      <Badge variant="secondary">Live voice interview</Badge>
      <h1
        className={`font-semibold tracking-tight ${
          compact ? "mt-3 text-xl" : "mt-5 text-3xl"
        }`}
      >
        {interviewerName}
      </h1>
      <p className="mt-2 text-muted-foreground">{round} interviewer</p>
      <div
        className={`flex w-full flex-col rounded-2xl border bg-card shadow-sm ${
          compact ? "mt-4 max-w-xs gap-3 p-4" : "mt-8 max-w-xl gap-4 p-7"
        }`}
      >
        <BarVisualizer
          state={state}
          trackRef={audioTrack}
          barCount={12}
          options={{ minHeight: compact ? 10 : 18, maxHeight: compact ? 44 : 90 }}
          className={`flex w-full items-center justify-center gap-2 [&_.lk-audio-bar]:block [&_.lk-audio-bar]:w-2 [&_.lk-audio-bar]:rounded-full [&_.lk-audio-bar]:bg-primary [&_.lk-audio-bar]:transition-[height] ${
            compact ? "h-16" : "h-28"
          }`}
        />
        <p className="text-sm font-medium" aria-live="polite">
          {status}
        </p>
        <p className="text-sm text-muted-foreground">
          Speak naturally. Your conversation is saved as a transcript.
        </p>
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
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border bg-card">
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
              h1: ({ children }) => <h3 className="text-lg font-semibold">{children}</h3>,
              h2: ({ children }) => <h3 className="mt-5 text-base font-semibold">{children}</h3>,
              h3: ({ children }) => <h4 className="mt-4 font-medium">{children}</h4>,
              p: ({ children }) => <p className="mt-2">{children}</p>,
              ul: ({ children }) => <ul className="mt-2 list-disc space-y-1 pl-5">{children}</ul>,
              ol: ({ children }) => <ol className="mt-2 list-decimal space-y-1 pl-5">{children}</ol>,
              code: ({ children, ...props }) => (
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs" {...props}>
                  {children}
                </code>
              ),
              pre: ({ children }) => (
                <pre className="mt-3 overflow-x-auto rounded bg-muted p-3 text-xs">{children}</pre>
              ),
            }}
          >
            {statement}
          </ReactMarkdown>
        </div>
      </ScrollArea>
    </section>
  );
}

function WorkspacePanel({
  activeRoundType,
  busy,
  onCanvasLiveChange,
  onCanvasChange,
  onCodeChange,
  onRun,
  workspace,
}: {
  activeRoundType: string;
  busy: boolean;
  onCanvasLiveChange: (canvasScene: unknown[]) => void;
  onCanvasChange: (canvasScene: unknown[]) => void;
  onCodeChange: (editorCode: string) => void;
  onRun: () => void;
  workspace: Workspace;
}) {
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
                  {workspace.lastRun.stdout || workspace.lastRun.stderr || "No output"}
                </pre>
              )}
            </div>
          </div>
        </TabsContent>
        <TabsContent value="canvas" className="min-h-0 flex-1">
          <div className="h-full overflow-hidden rounded-md border">
            <CanvasWorkspace
              initialScene={workspace.canvasScene}
              onLiveChange={onCanvasLiveChange}
              onPersist={onCanvasChange}
            />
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
  const [seconds, setSeconds] = useState(0);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const codeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingWorkspaceUpdate = useRef<Partial<Workspace>>({});
  const localWorkspaceOverlay = useRef<Partial<Workspace>>({});
  const workspaceSnapshotVersion = useRef(0);
  const workspaceWriteChain = useRef<Promise<void>>(Promise.resolve());
  const activeRound = interview?.rounds.find((round) => round.status === "active");
  const nextRound = interview?.rounds.find((round) => round.status === "pending");
  const voiceRequested = searchParams.get("voice") === "1";

  const applyServerWorkspace = useCallback((serverWorkspace: Workspace | null) => {
    workspaceSnapshotVersion.current += 1;
    setWorkspace(
      serverWorkspace
        ? { ...serverWorkspace, ...localWorkspaceOverlay.current }
        : serverWorkspace,
    );
  }, []);

  const refreshInterview = useCallback(
    (showError = false) => {
      const requestedWorkspaceVersion = workspaceSnapshotVersion.current;
      void api
        .getInterview(interviewId)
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
    [applyServerWorkspace, interviewId],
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
            Math.floor(
              (Date.now() - new Date(startedAt).getTime()) / 1000,
            ),
        ),
      );
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [activeRound]);

  useEffect(() => {
    const startedAt = activeRound?.startedAt;
    if (!startedAt) return;
    const pollTimer = window.setInterval(refreshInterview, 15_000);
    return () => window.clearInterval(pollTimer);
  }, [activeRound?.startedAt, refreshInterview]);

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
        })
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
      setWorkspace((current) => (current ? { ...current, ...update } : current));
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
    (editorCode: string) => syncWorkspace({ editorCode }),
    [syncWorkspace],
  );
  const handleCanvasChange = useCallback(
    (canvasScene: unknown[]) => syncWorkspace({ canvasScene }),
    [syncWorkspace],
  );
  const handleCanvasLiveChange = useCallback((canvasScene: unknown[]) => {
    setWorkspace((current) => {
      if (!current || sameCanvasScene(current.canvasScene, canvasScene)) {
        return current;
      }
      return { ...current, canvasScene };
    });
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
        current ? { ...current, messages: result.messages, rounds: result.rounds } : current,
      );
      applyServerWorkspace(result.workspace);
      setMessage("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to send message");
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
      toast.error(error instanceof Error ? error.message : "Unable to run code");
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.finishInterview(interviewId);
      router.push(`/interview/${interviewId}/report`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to finish interview");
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

  const workspaceVisible = activeRound?.type === "coding" || activeRound?.type === "system_design";
  const interviewerName = activeRound
    ? activeRound.type === "hr"
      ? "Priya"
      : activeRound.type === "coding"
        ? "Mateo"
        : "Dana"
    : "Interview complete";

  return (
    <VoiceSession
      interviewId={interviewId}
      disabled={!activeRound || busy}
      autoStart={voiceRequested}
      activeRoundType={activeRound?.type}
    >
      {({ connected: voiceConnected, controls, reviewControl, startControl }) => (
        <main className="flex h-screen min-h-0 flex-col bg-background">
          <nav className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4 text-sm">
            <div className="min-w-0 truncate font-medium">
              {interview.targetRole} @ {interview.company}
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              <Badge variant="secondary">
                {activeRound ? roundLabel(activeRound.type) : "Complete"}
              </Badge>
              <span className="hidden items-center gap-1 text-muted-foreground sm:flex">
                <Timer className="size-3.5" />
                {countdown}
              </span>
              <span className="hidden text-muted-foreground lg:inline">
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
              <Button size="sm" variant="outline" onClick={() => void finish()} disabled={busy}>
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
              />
              {transcriptOpen && (
                <aside className="absolute inset-y-3 left-3 z-10 flex w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-lg border bg-background shadow-lg">
                  <div className="flex items-center justify-between border-b px-3 py-2">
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
              <div className={`flex min-h-0 flex-1 ${workspaceVisible ? "flex-col lg:flex-row" : ""}`}>
                <VoiceStage
                  interviewerName={interviewerName}
                  round={activeRound ? roundLabel(activeRound.type) : "Interview"}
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
                workspace={workspace}
              />
            </div>
          )}
        </main>
      )}
    </VoiceSession>
  );
}
