"use client";

import {
  LiveKitRoom,
  RoomAudioRenderer,
  useDataChannel,
  useRoomContext,
  useTrackToggle,
  useVoiceAssistant,
} from "@livekit/components-react";
import { RoomEvent, Track } from "livekit-client";
import { LoaderCircle, Mic, MicOff, PhoneOff, Volume2 } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, type LiveKitToken } from "@/lib/api";

const WORKSPACE_TOPIC = "onsite.workspace";
const ROUND_SYNC_TOPIC = "onsite.round";
const encoder = new TextEncoder();

function AskForReviewButton({
  activeRoundType,
}: {
  activeRoundType?: "hr" | "coding" | "system_design";
}) {
  const { isSending, send } = useDataChannel(WORKSPACE_TOPIC);
  if (activeRoundType !== "coding" && activeRoundType !== "system_design") return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={isSending}
      onClick={() =>
        void send(
          encoder.encode(JSON.stringify({ kind: "review_request" })),
          { reliable: true, topic: WORKSPACE_TOPIC },
        ).catch((error) =>
          toast.error(error instanceof Error ? error.message : "Unable to request a review"),
        )
      }
    >
      Ask about my work
    </Button>
  );
}

export type VoiceSessionState = {
  connected: boolean;
  controls: ReactNode;
  reviewControl: ReactNode;
  startControl: ReactNode;
};

function VoiceRoomControls({ onLeave }: { onLeave: () => void }) {
  const { buttonProps, enabled, pending } = useTrackToggle({
    source: Track.Source.Microphone,
    onDeviceError: (error) => toast.error(error.message),
  });
  const { state } = useVoiceAssistant();
  const talking = state === "speaking";
  const label = talking
    ? "Interviewer speaking"
    : state === "connecting"
      ? "Connecting"
      : "Listening";

  return (
    <div className="flex items-center gap-2">
      <span
        className="hidden items-center gap-1 text-xs text-muted-foreground md:flex"
        aria-live="polite"
      >
        <Volume2 className={talking ? "size-3 text-primary" : "size-3"} />
        {label}
      </span>
      <Button
        {...buttonProps}
        size="sm"
        variant="outline"
        disabled={pending}
        aria-label={enabled ? "Mute microphone" : "Unmute microphone"}
      >
        {enabled ? <Mic className="size-4" /> : <MicOff className="size-4" />}
        <span className="hidden sm:inline">{enabled ? "Mute" : "Unmute"}</span>
      </Button>
      <Button size="sm" variant="outline" onClick={onLeave}>
        <PhoneOff className="size-4" />
        <span className="hidden sm:inline">Leave voice</span>
      </Button>
    </div>
  );
}

function VoiceRoundSync({ onRoundChanged }: { onRoundChanged?: () => void }) {
  const room = useRoomContext();

  useEffect(() => {
    if (!onRoundChanged) return;
    const handleRoundSync = (
      payload: Uint8Array,
      _participant: unknown,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic !== ROUND_SYNC_TOPIC) return;
      try {
        const message = JSON.parse(new TextDecoder().decode(payload)) as {
          kind?: unknown;
        };
        if (
          message.kind !== "round_changed" &&
          message.kind !== "interview_completed"
        )
          return;
        onRoundChanged();
      } catch {
        // Ignore malformed voice state messages.
      }
    };
    room.on(RoomEvent.DataReceived, handleRoundSync);
    return () => {
      room.off(RoomEvent.DataReceived, handleRoundSync);
    };
  }, [onRoundChanged, room]);

  return null;
}

export function VoiceSession({
  interviewId,
  disabled,
  autoStart = false,
  activeRoundType,
  onRoundChanged,
  children,
}: {
  interviewId: string;
  disabled?: boolean;
  autoStart?: boolean;
  activeRoundType?: "hr" | "coding" | "system_design";
  onRoundChanged?: () => void;
  children: (state: VoiceSessionState) => ReactNode;
}) {
  const [credentials, setCredentials] = useState<LiveKitToken | null>(null);
  const [connecting, setConnecting] = useState(false);
  const autoStartAttempted = useRef(false);

  const start = useCallback(async () => {
    if (disabled || connecting || credentials) return;
    setConnecting(true);
    try {
      setCredentials(await api.createLiveKitToken(interviewId));
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to start voice mode.",
      );
    } finally {
      setConnecting(false);
    }
  }, [connecting, credentials, disabled, interviewId]);

  useEffect(() => {
    if (!autoStart || autoStartAttempted.current || disabled || credentials) return;
    autoStartAttempted.current = true;
    void start();
  }, [autoStart, credentials, disabled, start]);

  const startControl = (
    <Button
      size="sm"
      variant="outline"
      onClick={() => void start()}
      disabled={disabled || connecting}
    >
      {connecting ? (
        <LoaderCircle className="size-4 animate-spin" />
      ) : (
        <Mic className="size-4" />
      )}
      {connecting ? "Connecting" : "Start voice"}
    </Button>
  );

  if (!credentials) {
    return <>{children({ connected: false, controls: null, reviewControl: null, startControl })}</>;
  }

  return (
    <LiveKitRoom
      audio
      connect
      serverUrl={credentials.url}
      token={credentials.token}
      onDisconnected={() => setCredentials(null)}
      onError={(error) => toast.error(error.message)}
    >
      <RoomAudioRenderer />
      <VoiceRoundSync onRoundChanged={onRoundChanged} />
      {children({
        connected: true,
        controls: <VoiceRoomControls onLeave={() => setCredentials(null)} />,
        reviewControl: <AskForReviewButton activeRoundType={activeRoundType} />,
        startControl,
      })}
    </LiveKitRoom>
  );
}
