"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, Mic, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

type Accent = "cyan" | "violet" | "emerald";

const agents: Array<{
  name: string;
  role: string;
  description: string;
  accent: Accent;
  motif: "code" | "canvas" | "none";
}> = [
  {
    name: "Priya",
    role: "HR Round",
    description: "Priya runs a behavioral interview grounded in your resume. She uses focused follow ups to uncover your ownership, decisions, and impact.",
    accent: "cyan",
    motif: "none",
  },
  {
    name: "Mateo",
    role: "Coding Round",
    description: "Mateo watches the code editor as you solve a problem live. He runs real tests and evaluates the reasoning behind your solution.",
    accent: "violet",
    motif: "code",
  },
  {
    name: "Dana",
    role: "System Design Round",
    description: "Dana reads the architecture on your canvas and explores its tradeoffs with you, from reliability to the paths through your real diagram.",
    accent: "emerald",
    motif: "canvas",
  },
];

const accents = {
  cyan: {
    bar: "bg-cyan-200 shadow-[0_0_16px_rgba(103,232,249,0.35)]",
    button: "bg-cyan-200 text-black hover:bg-cyan-100 hover:shadow-[0_0_34px_rgba(103,232,249,0.45)]",
    glow: "bg-[radial-gradient(circle_at_center,rgba(34,211,238,0.2),transparent_60%)]",
    text: "text-cyan-200",
  },
  violet: {
    bar: "bg-violet-300 shadow-[0_0_16px_rgba(196,181,253,0.35)]",
    button: "bg-violet-300 text-black hover:bg-violet-200 hover:shadow-[0_0_34px_rgba(196,181,253,0.45)]",
    glow: "bg-[radial-gradient(circle_at_center,rgba(139,92,246,0.22),transparent_60%)]",
    text: "text-violet-300",
  },
  emerald: {
    bar: "bg-emerald-300 shadow-[0_0_16px_rgba(110,231,183,0.35)]",
    button: "bg-emerald-300 text-black hover:bg-emerald-200 hover:shadow-[0_0_34px_rgba(110,231,183,0.45)]",
    glow: "bg-[radial-gradient(circle_at_center,rgba(52,211,153,0.2),transparent_60%)]",
    text: "text-emerald-300",
  },
};

type ScrollStoryProps = {
  onStart: () => void;
  starting: boolean;
};

export function ScrollStory({ onStart, starting }: ScrollStoryProps) {
  return (
    <main className="bg-[#07080a] text-white">
      <HeroChapter />
      {agents.map((agent) => <AgentChapter agent={agent} key={agent.name} />)}
      <FinalChapter onStart={onStart} starting={starting} />
    </main>
  );
}

// Each chapter is exactly one screen tall. Content fades and lifts in when the
// chapter is centered in the viewport and holds while it is on screen, so there
// is never an empty stretch of scrolling between chapters.
function useInView() {
  const ref = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const element = ref.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const mid = window.innerHeight / 2;
      // In view once the chapter covers the middle of the screen.
      setInView(rect.top <= mid && rect.bottom >= mid);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  return { ref, inView };
}

function HeroChapter() {
  return (
    <section className="flex min-h-screen items-center justify-center overflow-hidden px-6 text-center">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(circle_at_center,rgba(125,211,252,0.14),transparent_58%)]" />
      <div>
        <AmbientVisualizer />
        <p className="mt-12 text-sm font-medium uppercase tracking-[0.2em] text-cyan-200">Onsite</p>
        <h1 className="mt-4 text-5xl font-semibold tracking-[-0.06em] sm:text-7xl lg:text-8xl">Three interviewers.<br />One session.</h1>
        <p className="mx-auto mt-6 max-w-xl text-base leading-7 text-white/60 sm:text-lg">Your full technical onsite, simulated. Resume in, a scored readiness report out.</p>
      </div>
      <div className="absolute bottom-8 flex flex-col items-center gap-2 text-xs uppercase tracking-[0.16em] text-white/40"><span>Scroll to meet your interviewers</span><ChevronDown className="size-4 motion-safe:animate-bounce" /></div>
    </section>
  );
}

function AgentChapter({ agent }: { agent: (typeof agents)[number] }) {
  const { ref, inView } = useInView();
  const energy = inView ? 1 : 0.2;

  return (
    <section
      className="relative flex min-h-screen items-center justify-center overflow-hidden px-6 text-center"
      ref={ref}
    >
      <div className={`pointer-events-none absolute inset-0 -z-10 transition-opacity duration-700 ${accents[agent.accent].glow}`} style={{ opacity: inView ? 1 : 0.25 }} />
      <VisualMotif motif={agent.motif} opacity={inView ? 0.42 : 0} />
      <div
        className="relative z-10 max-w-2xl transition-all duration-700 ease-out"
        style={{ opacity: inView ? 1 : 0, transform: `translateY(${inView ? 0 : 48}px)` }}
      >
        <AgentVisualizer accent={agent.accent} energy={energy} />
        <p className={`mt-12 text-sm font-medium uppercase tracking-[0.22em] ${accents[agent.accent].text}`}>{agent.role}</p>
        <h2 className="mt-4 text-6xl font-semibold tracking-[-0.06em] sm:text-8xl">{agent.name}</h2>
        <p className="mx-auto mt-6 max-w-xl text-base leading-7 text-white/65 sm:text-lg">{agent.description}</p>
      </div>
    </section>
  );
}

function FinalChapter({ onStart, starting }: ScrollStoryProps) {
  const { ref, inView } = useInView();

  return (
    <section
      className="relative flex min-h-screen items-center justify-center overflow-hidden px-6 text-center"
      ref={ref}
    >
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(circle_at_35%_50%,rgba(34,211,238,0.2),transparent_42%),radial-gradient(circle_at_50%_35%,rgba(139,92,246,0.2),transparent_42%),radial-gradient(circle_at_70%_55%,rgba(52,211,153,0.2),transparent_42%)] transition-opacity duration-700" style={{ opacity: inView ? 1 : 0 }} />
      <div className="max-w-2xl transition-all duration-700 ease-out" style={{ opacity: inView ? 1 : 0, transform: `translateY(${inView ? 0 : 40}px)` }}>
          <div className="flex h-32 items-center justify-center gap-3 sm:h-40"><MiniVisualizer accent="cyan" /><MiniVisualizer accent="violet" /><MiniVisualizer accent="emerald" /></div>
          <p className="mt-10 text-sm font-medium uppercase tracking-[0.22em] text-white/50">Your next full practice session</p>
          <h2 className="mt-4 text-5xl font-semibold tracking-[-0.06em] sm:text-7xl">Ready to see the evidence?</h2>
          <Button className="mt-8 h-12 bg-white px-6 text-black shadow-lg shadow-black/30 transition-all hover:scale-[1.03] hover:bg-white/90" disabled={starting} onClick={onStart} type="button">{starting ? <LoaderCircle className="size-4 animate-spin" /> : <Mic className="size-4" />}Start Interview</Button>
          <p className="mt-3 text-sm text-white/45">Upload resume + job description to personalize every round.</p>
          <p className="mt-8 text-xs text-white/40">Built with Codex and GPT-5.6. Voice via GPT Realtime on LiveKit.</p>
        </div>
    </section>
  );
}

function AmbientVisualizer() {
  return <AgentVisualizer accent="cyan" energy={0.3} />;
}

function AgentVisualizer({ accent, energy }: { accent: Accent; energy: number }) {
  const [frame, setFrame] = useState(0);
  const patterns = [[30, 56, 84, 52, 36, 68, 42], [48, 104, 58, 118, 74, 92, 52], [34, 70, 124, 46, 100, 62, 88], [74, 42, 92, 128, 54, 82, 38]];
  const active = energy > 0.55;

  useEffect(() => {
    const timer = window.setInterval(() => setFrame((current) => (current + 1) % patterns.length), active ? 150 : 760);
    return () => window.clearInterval(timer);
  }, [active]);

  return (
    <div className="mx-auto flex h-44 max-w-sm items-center justify-center gap-2 sm:h-56 sm:gap-3">
      {patterns[frame].map((height, index) => (
        <span className={`w-2.5 rounded-full transition-[height] ease-out sm:w-3 ${accents[accent].bar}`} key={index} style={{ height: 28 + height * (0.28 + energy * 0.72), transitionDuration: active ? "150ms" : "700ms" }} />
      ))}
    </div>
  );
}

function MiniVisualizer({ accent }: { accent: Accent }) {
  return <div className={`flex h-28 items-center gap-1.5 ${accents[accent].text}`}>{[40, 72, 52, 86, 44].map((height, index) => <span className={`w-2 rounded-full motion-safe:animate-pulse ${accents[accent].bar}`} key={index} style={{ height, animationDelay: `${index * 120}ms` }} />)}</div>;
}

function VisualMotif({ motif, opacity }: { motif: "code" | "canvas" | "none"; opacity: number }) {
  if (motif === "code") return <pre aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 -z-0 w-[38rem] max-w-[90vw] -translate-x-1/2 -translate-y-1/2 text-left font-mono text-sm leading-8 text-violet-200/50" style={{ opacity, transform: `translate(-50%, -50%) translateY(${(1 - opacity) * 40}px)` }}><code>{`function solve(input) {\n  const seen = new Map();\n  for (const value of input) {\n    if (seen.has(value)) return value;\n    seen.set(value, true);\n  }\n}`}</code></pre>;
  if (motif === "canvas") return <svg aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 -z-0 h-auto w-[36rem] max-w-[90vw] -translate-x-1/2 -translate-y-1/2 text-emerald-200/50" style={{ opacity, transform: `translate(-50%, -50%) scale(${0.92 + opacity * 0.08})` }} viewBox="0 0 520 240"><g fill="none" stroke="currentColor" strokeWidth="1.4"><rect height="48" rx="7" width="86" x="15" y="96" /><rect height="48" rx="7" width="86" x="217" y="96" /><rect height="48" rx="7" width="86" x="419" y="35" /><rect height="48" rx="7" width="86" x="419" y="159" /><path d="M101 120h116M303 108l116-47M303 132l116 47" /></g><g fill="currentColor" fontFamily="var(--font-sans)" fontSize="13" textAnchor="middle"><text x="58" y="125">Client</text><text x="260" y="125">API</text><text x="462" y="65">Cache</text><text x="462" y="189">Postgres</text></g></svg>;
  return null;
}

