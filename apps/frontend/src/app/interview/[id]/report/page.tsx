"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Sparkles,
  Target,
} from "lucide-react";
import { api, type FinalReport } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const roundNames: Record<string, string> = {
  hr: "Priya, HR",
  coding: "Mateo, Coding",
  system_design: "Dana, System design",
};

const readinessCopy = {
  ready: { label: "Ready", detail: "You showed the signals expected for this interview.", tone: "text-emerald-200", badge: "border-emerald-200/20 bg-emerald-200/10 text-emerald-100" },
  almost: { label: "Almost ready", detail: "You are close, with a few targeted gaps to close.", tone: "text-cyan-200", badge: "border-cyan-200/20 bg-cyan-200/10 text-cyan-100" },
  not_yet: { label: "Not yet", detail: "Use the evidence below to focus your next practice session.", tone: "text-amber-200", badge: "border-amber-200/20 bg-amber-200/10 text-amber-100" },
};

export default function ReportPage() {
  const { id } = useParams<{ id: string }>();
  const [report, setReport] = useState<FinalReport | null>(null);

  useEffect(() => {
    api.getReport(id).then(setReport).catch(() => setReport(null));
  }, [id]);

  if (!report) {
    return <main className="grid min-h-screen place-items-center bg-[#07080a]"><LoaderCircle className="size-7 animate-spin text-cyan-200" /></main>;
  }

  const readiness = readinessCopy[report.overallReadiness];

  return (
    <main className="min-h-screen overflow-hidden bg-[#07080a] px-5 py-8 text-white sm:px-8 sm:py-10">
      <div className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(circle_at_82%_12%,rgba(34,211,238,0.14),transparent_25%),radial-gradient(circle_at_15%_78%,rgba(139,92,246,0.1),transparent_30%)]" />
      <div className="mx-auto max-w-7xl">
        <header className="flex items-center justify-between gap-4">
          <Link className="inline-flex items-center gap-2 text-sm text-white/55 transition-colors hover:text-white" href="/">
            <ArrowLeft className="size-4" />
            Back to Onsite
          </Link>
          <span className="hidden items-center gap-2 text-xs uppercase tracking-[0.16em] text-white/40 sm:flex"><Sparkles className="size-3.5 text-cyan-200" />Readiness report</span>
        </header>

        <section className="grid gap-8 pb-12 pt-14 lg:grid-cols-[1.1fr_0.9fr] lg:items-end lg:pb-16">
          <div>
            <Badge className={`border ${readiness.badge}`} variant="secondary">{readiness.label}</Badge>
            <p className="mt-6 text-xs font-medium uppercase tracking-[0.2em] text-cyan-200">Your interview is complete</p>
            <h1 className="mt-4 max-w-3xl text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">Here is what to practice next.</h1>
          </div>
          <p className="max-w-xl text-base leading-7 text-white/60 sm:text-lg">{report.summary}</p>
        </section>

        <section className="grid gap-4 md:grid-cols-3">
          {report.perRound.map((round) => <RoundCard key={round.round} round={round} />)}
        </section>

        <section className="mt-14 grid gap-5 lg:grid-cols-2">
          <InsightCard bullet="bg-emerald-200" icon={CheckCircle2} items={report.strengths} title="Signals you showed" tone="text-emerald-200" />
          <InsightCard bullet="bg-amber-200" icon={CircleAlert} items={report.gaps} title="Signals to strengthen" tone="text-amber-200" />
        </section>

        <section className="mt-14 pb-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.18em] text-cyan-200">Deliberate practice</p>
              <h2 className="mt-3 text-3xl font-semibold tracking-[-0.04em]">Your seven-day plan</h2>
            </div>
            <p className="max-w-md text-sm leading-6 text-white/50">Use this sequence to turn the gaps from this session into visible improvement.</p>
          </div>
          <div className="mt-7 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {report.sevenDayPlan.map((item) => (
              <article className="rounded-xl border border-white/10 bg-white/[0.035] p-5" key={item.day}>
                <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-cyan-200"><CalendarDays className="size-3.5" />Day {item.day}</div>
                <p className="mt-3 text-sm leading-6 text-white/75">{item.focus}</p>
              </article>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

function RoundCard({ round }: { round: FinalReport["perRound"][number] }) {
  const scoreEntries = Object.entries(round.scores);
  const average = scoreEntries.length ? scoreEntries.reduce((total, [, score]) => total + score, 0) / scoreEntries.length : 0;

  return (
    <Card className="border-white/10 bg-white/[0.04] text-white shadow-lg shadow-black/15">
      <CardHeader className="flex-row items-start justify-between space-y-0 pb-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-cyan-200">Round score</p>
          <CardTitle className="mt-3 text-xl text-white">{roundNames[round.round] ?? round.round}</CardTitle>
        </div>
        <div className="text-right"><p className="text-3xl font-semibold tracking-tight text-white">{average.toFixed(1)}</p><p className="mt-1 text-xs text-white/45">out of 5</p></div>
      </CardHeader>
      <CardContent className="space-y-4">
        {scoreEntries.map(([dimension, score]) => (
          <div key={dimension}>
            <div className="flex justify-between gap-4 text-sm"><span className="capitalize text-white/70">{dimension.replaceAll("_", " ")}</span><span className="font-medium text-white">{score}/5</span></div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-cyan-200" style={{ width: `${Math.max(0, Math.min(100, score * 20))}%` }} /></div>
          </div>
        ))}
        <div className="border-t border-white/10 pt-4"><p className="text-xs font-medium uppercase tracking-[0.14em] text-white/40">Evidence</p><p className="mt-2 text-sm leading-6 text-white/60">{round.evidence}</p></div>
      </CardContent>
    </Card>
  );
}

function InsightCard({ icon: Icon, items, title, tone, bullet }: { icon: typeof Target; items: string[]; title: string; tone: string; bullet: string }) {
  return (
    <Card className="border-white/10 bg-white/[0.035] text-white">
      <CardHeader className="flex-row items-center gap-3 space-y-0"><Icon className={`size-5 ${tone}`} /><CardTitle className="text-xl text-white">{title}</CardTitle></CardHeader>
      <CardContent>
        <ul className="space-y-3">
          {items.map((item) => <li className="flex gap-3 text-sm leading-6 text-white/65" key={item}><span className={`mt-2 size-1.5 shrink-0 rounded-full ${bullet}`} />{item}</li>)}
        </ul>
      </CardContent>
    </Card>
  );
}
