"use client";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Code2, LoaderCircle, Play, Send, Timer, Workflow } from "lucide-react";
import { toast } from "sonner";
import { api, type Interview, type Workspace } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

const MonacoEditor = dynamic(() => import("@monaco-editor/react"), {
  ssr: false,
});
const Excalidraw = dynamic(
  () => import("@excalidraw/excalidraw").then((module) => module.Excalidraw),
  { ssr: false },
);
const roundLabel = (type: string) =>
  type === "hr" ? "HR" : type === "system_design" ? "System design" : "Coding";

function CanvasWorkspace({
  initialScene,
  onPersist,
}: {
  initialScene: unknown[];
  onPersist: (scene: unknown[]) => void;
}) {
  const initialData = useRef({ elements: initialScene as never[] });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persist = useCallback(
    (elements: readonly unknown[]) => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => onPersist([...elements]), 500);
    },
    [onPersist],
  );
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );
  return <Excalidraw initialData={initialData.current} onChange={persist} />;
}

export function InterviewShell({ interviewId }: { interviewId: string }) {
  const router = useRouter();
  const [interview, setInterview] = useState<Interview | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const codeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCodeUpdate = useRef<Partial<Workspace>>({});
  const workspaceWriteChain = useRef<Promise<void>>(Promise.resolve());
  const activeRound = interview?.rounds.find(
    (round) => round.status === "active",
  );
  const nextRound = interview?.rounds.find(
    (round) => round.status === "pending",
  );
  useEffect(() => {
    api
      .getInterview(interviewId)
      .then((data) => {
        setInterview(data);
        setWorkspace(data.workspace);
      })
      .catch((error) => toast.error(error.message));
  }, [interviewId]);
  useEffect(() => {
    if (!activeRound?.startedAt) return;
    const update = () =>
      setSeconds(
        Math.max(
          0,
          activeRound.plannedMinutes * 60 -
            Math.floor(
              (Date.now() - new Date(activeRound.startedAt!).getTime()) / 1000,
            ),
        ),
      );
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [activeRound?.id, activeRound?.startedAt, activeRound?.plannedMinutes]);
  useEffect(() => {
    if (!activeRound?.startedAt) return;
    const refreshActiveRound = () => {
      void api
        .getInterview(interviewId)
        .then((data) => {
          setInterview(data);
          setWorkspace(data.workspace);
        })
        .catch(() => undefined);
    };
    const pollTimer = window.setInterval(refreshActiveRound, 15_000);
    return () => window.clearInterval(pollTimer);
  }, [activeRound?.id, activeRound?.startedAt, activeRound?.plannedMinutes, interviewId]);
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
        .then(() => api.saveWorkspace(interviewId, update))
        .then(() => undefined)
        .catch((error) => {
          toast.error(
            error instanceof Error ? error.message : "Unable to save workspace",
          );
        });
      return workspaceWriteChain.current;
    },
    [interviewId],
  );
  const flushCodeWorkspace = useCallback(async () => {
    if (codeSaveTimer.current) {
      clearTimeout(codeSaveTimer.current);
      codeSaveTimer.current = null;
    }
    const update = pendingCodeUpdate.current;
    pendingCodeUpdate.current = {};
    if (Object.keys(update).length) await queueWorkspaceWrite(update);
  }, [queueWorkspaceWrite]);
  const syncWorkspace = useCallback(
    (update: Partial<Workspace>) => {
      setWorkspace((current) =>
        current ? { ...current, ...update } : current,
      );
      pendingCodeUpdate.current = { ...pendingCodeUpdate.current, ...update };
      if (codeSaveTimer.current) clearTimeout(codeSaveTimer.current);
      codeSaveTimer.current = setTimeout(() => {
        void flushCodeWorkspace();
      }, 500);
    },
    [flushCodeWorkspace],
  );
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
      const result = await api.sendMessage(interviewId, message.trim());
      setInterview((current) =>
        current
          ? { ...current, messages: result.messages, rounds: result.rounds }
          : current,
      );
      setWorkspace(result.workspace);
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
      setWorkspace({ ...workspace, lastRun });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to run code",
      );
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
  if (!interview || !workspace)
    return (
      <div className="grid h-screen place-items-center">
        <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  return (
    <main className="flex h-screen min-h-0 flex-col bg-background">
      <nav className="flex h-12 shrink-0 items-center justify-between border-b px-4 text-sm">
        <div className="font-medium">
          {interview.targetRole} @ {interview.company}
        </div>
        <div className="flex items-center gap-3">
          <Badge variant="secondary">
            {activeRound ? roundLabel(activeRound.type) : "Complete"}
          </Badge>
          <span className="flex items-center gap-1 text-muted-foreground">
            <Timer className="size-3.5" />
            {countdown}
          </span>
          <span className="hidden text-muted-foreground sm:inline">
            Next: {nextRound ? roundLabel(nextRound.type) : "Report"}
          </span>
          <Button size="sm" variant="outline" onClick={() => void finish()} disabled={busy}>Finish interview</Button>
        </div>
      </nav>
      <div className="flex min-h-0 flex-1">
        <section className="flex w-[30%] min-w-80 max-w-[30%] flex-col border-r">
          <ScrollArea className="min-h-0 flex-1 p-4">
            <div className="space-y-4">
              {interview.messages.map((item) => (
                <div
                  className={`rounded-lg p-3 text-sm ${item.role === "candidate" ? "ml-6 bg-primary text-primary-foreground" : "mr-6 bg-muted"}`}
                  key={item.id}
                >
                  {item.role === "candidate" ? item.content : (
                    <ReactMarkdown
                      components={{
                        code: ({ children, ...props }) => <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-xs" {...props}>{children}</code>,
                        pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded bg-background/70 p-2 text-xs">{children}</pre>,
                        ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
                        ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
                        p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
                      }}
                    >
                      {item.content}
                    </ReactMarkdown>
                  )}
                </div>
              ))}
              {!interview.messages.length && (
                <p className="text-sm text-muted-foreground">
                  Your interviewer is preparing the opening question.
                </p>
              )}
            </div>
          </ScrollArea>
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
        <section className="min-w-0 flex-1 p-4">
          <Tabs defaultValue="code" className="flex h-full flex-col">
            <TabsList className="w-fit">
              <TabsTrigger value="code">
                <Code2 className="mr-2 size-4" />
                Code
              </TabsTrigger>
              <TabsTrigger value="canvas">
                <Workflow className="mr-2 size-4" />
                Canvas
              </TabsTrigger>
            </TabsList>
            <TabsContent value="code" className="min-h-0 flex-1">
              <div className="flex h-full flex-col gap-3">
                <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
                  <MonacoEditor
                    height="100%"
                    language={workspace.editorLanguage}
                    theme="vs-dark"
                    value={workspace.editorCode}
                    onChange={(value) =>
                      syncWorkspace({ editorCode: value ?? "" })
                    }
                    options={{ minimap: { enabled: false }, fontSize: 14 }}
                  />
                </div>
                <div className="flex items-center gap-3">
                  <Button onClick={() => void run()} disabled={busy}>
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
              </div>
            </TabsContent>
            <TabsContent value="canvas" className="min-h-0 flex-1">
              <div className="h-full overflow-hidden rounded-md border">
                <CanvasWorkspace
                  initialScene={workspace.canvasScene}
                  onPersist={(canvasScene) => {
                    void queueWorkspaceWrite({ canvasScene });
                  }}
                />
              </div>
            </TabsContent>
          </Tabs>
        </section>
      </div>
    </main>
  );
}
