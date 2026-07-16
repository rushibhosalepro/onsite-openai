"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { api, type FinalReport } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function ReportPage() {
  const { id } = useParams<{ id: string }>();
  const [report, setReport] = useState<FinalReport | null>(null);
  useEffect(() => { api.getReport(id).then(setReport).catch(() => setReport(null)); }, [id]);
  if (!report) return <main className="grid min-h-screen place-items-center"><LoaderCircle className="size-6 animate-spin" /></main>;
  return <main className="min-h-screen bg-muted/30 p-6"><div className="mx-auto max-w-4xl space-y-5"><Card><CardHeader><Badge className="w-fit" variant={report.overallReadiness === "ready" ? "default" : "secondary"}>{report.overallReadiness.replace("_", " ")}</Badge><CardTitle>Interview report</CardTitle></CardHeader><CardContent>{report.summary}</CardContent></Card><div className="grid gap-5 md:grid-cols-2">{report.perRound.map((round) => <Card key={round.round}><CardHeader><CardTitle className="capitalize">{round.round}</CardTitle></CardHeader><CardContent className="space-y-3">{Object.entries(round.scores).map(([dimension, score]) => <div key={dimension}><div className="flex justify-between text-sm"><span>{dimension}</span><span>{score}/5</span></div><div className="mt-1 h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" style={{ width: `${score * 20}%` }} /></div></div>)}<p className="text-sm text-muted-foreground">{round.evidence}</p></CardContent></Card>)}</div><div className="grid gap-5 md:grid-cols-2"><Card><CardHeader><CardTitle>Strengths</CardTitle></CardHeader><CardContent><ul className="list-disc space-y-2 pl-5">{report.strengths.map((item) => <li key={item}>{item}</li>)}</ul></CardContent></Card><Card><CardHeader><CardTitle>Gaps</CardTitle></CardHeader><CardContent><ul className="list-disc space-y-2 pl-5">{report.gaps.map((item) => <li key={item}>{item}</li>)}</ul></CardContent></Card></div><Card><CardHeader><CardTitle>7-day practice plan</CardTitle></CardHeader><CardContent className="grid gap-3 sm:grid-cols-2">{report.sevenDayPlan.map((item) => <div className="rounded border p-3" key={item.day}><p className="font-medium">Day {item.day}</p><p className="text-sm text-muted-foreground">{item.focus}</p></div>)}</CardContent></Card></div></main>;
}
