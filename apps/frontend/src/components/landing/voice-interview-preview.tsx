"use client";

import { useEffect, useState } from "react";

const interviewers = [
  {
    name: "Priya",
    round: "HR",
    barClass: "bg-sky-500",
    activePill: "bg-sky-100 text-sky-700",
    glow: "rgba(56,189,248,0.28)",
    line: "Your resume says you led that migration. What was your call when the rollback failed?",
  },
  {
    name: "Mateo",
    round: "Coding",
    barClass: "bg-violet-500",
    activePill: "bg-violet-100 text-violet-700",
    glow: "rgba(167,139,250,0.3)",
    line: "Your tests pass except the single element case. Walk me through nums with one value.",
  },
  {
    name: "Dana",
    round: "System design",
    barClass: "bg-emerald-500",
    activePill: "bg-emerald-100 text-emerald-700",
    glow: "rgba(52,211,153,0.28)",
    line: "Your cache sits between the API and Postgres. What is the invalidation story on a write?",
  },
];

const BARS = 6;
const envelope = Array.from({ length: BARS }, (_, i) => {
  const d = Math.abs(i - (BARS - 1) / 2) / ((BARS - 1) / 2);
  return 0.4 + (1 - d * d) * 0.6;
});

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}

function VoiceWave({ barClass, reduced }: { barClass: string; reduced: boolean }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => setT((n) => n + 1), 140);
    return () => window.clearInterval(timer);
  }, [reduced]);

  return (
    <div className="flex h-28 items-center justify-center gap-2.5">
      {envelope.map((env, i) => {
        const sharedPulse = 0.54 + 0.3 * Math.sin(t * 0.42);
        const variation = 0.1 * Math.sin(t * 0.77 + i * 1.35);
        const wave = reduced ? 0.55 : Math.max(0.2, sharedPulse + variation);
        const height = 18 + env * wave * 84;
        return (
          <span
            className={`w-3 rounded-full transition-[height,background-color] duration-220 ease-out ${barClass}`}
            key={i}
            style={{ height: Math.round(height) }}
          />
        );
      })}
    </div>
  );
}

export function VoiceInterviewPreview() {
  const [index, setIndex] = useState(0);
  const [caption, setCaption] = useState("");
  const [enter, setEnter] = useState(true);
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const active = interviewers[index];

  // Auto-rotate, but hold while a reader is hovering the card.
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(
      () => setIndex((current) => (current + 1) % interviewers.length),
      5200,
    );
    return () => window.clearTimeout(timer);
  }, [index, paused]);

  // Crossfade the name and quote in whenever the interviewer changes.
  useEffect(() => {
    setEnter(false);
    const id = window.setTimeout(() => setEnter(true), 60);
    return () => window.clearTimeout(id);
  }, [index]);

  useEffect(() => {
    if (reduced) {
      setCaption(active.line);
      return;
    }
    setCaption("");
    let char = 0;
    const timer = window.setInterval(() => {
      char += 1;
      setCaption(active.line.slice(0, char));
      if (char >= active.line.length) window.clearInterval(timer);
    }, 22);
    return () => window.clearInterval(timer);
  }, [active.line, reduced]);

  const typing = !reduced && caption.length < active.line.length;

  return (
    <section
      aria-label="Preview of a live Onsite voice interview"
      className="flex flex-col items-center text-center"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="flex items-center gap-2">
        {interviewers.map((agent, i) => (
          <button
            className={`rounded-full px-3 py-1 text-sm transition-all duration-300 ${
              i === index
                ? `font-medium ${agent.activePill}`
                : "text-muted-foreground hover:text-foreground"
            }`}
            key={agent.name}
            onClick={() => setIndex(i)}
            type="button"
          >
            {agent.name}
          </button>
        ))}
      </div>

      <div className="relative mt-7">
        <div
          className="pointer-events-none absolute -inset-8 -z-10 rounded-full blur-3xl transition-[background] duration-700"
          style={{ background: `radial-gradient(circle at center, ${active.glow}, transparent 70%)` }}
        />
        <div className="grid size-60 place-items-center rounded-[2.5rem] bg-white shadow-xl shadow-black/5 ring-1 ring-black/5">
          <VoiceWave barClass={active.barClass} reduced={reduced} />
        </div>
      </div>

      <div
        className="mt-7 transition-all duration-500 ease-out"
        style={{ opacity: enter ? 1 : 0, transform: `translateY(${enter ? 0 : 12}px)` }}
      >
        <p className="text-xl font-semibold tracking-tight">
          {active.name}
          <span className="ml-2 text-sm font-normal text-muted-foreground">{active.round} round</span>
        </p>
        <p aria-live="polite" className="mx-auto mt-2 flex h-14 max-w-sm items-start justify-center text-sm leading-6 text-muted-foreground">
          <span>
            {caption}
            {typing ? (
              <span className={`ml-0.5 inline-block h-4 w-px animate-pulse align-middle ${active.barClass}`} />
            ) : null}
          </span>
        </p>
      </div>

      <div className="mt-8 w-64 border-t pt-5">
        <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
          3 rounds &middot; Live scoring &middot; 7 day plan
        </p>
        <p className="mt-2 text-xs text-muted-foreground/70">
          Real time voice via LiveKit and GPT Realtime
        </p>
      </div>
    </section>
  );
}
