"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Mic, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api, type SetupData } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Company_Name,
  Job_description,
  TARGET_ROLE,
  USER_NAME,
  User_Resume,
} from "@/lib/test";

const emptySetup: SetupData = {
  candidateName: USER_NAME,
  targetRole: TARGET_ROLE,
  company: Company_Name,
  resume: User_Resume,
  jobDescription: Job_description,
  rounds: [
    { type: "hr", minutes: 8 },
    { type: "coding", minutes: 12 },
    { type: "system_design", minutes: 10 },
  ],
};

const roundLabels = {
  hr: "HR",
  coding: "Coding",
  system_design: "System Design",
};

const defaultMinutes = { hr: 8, coding: 12, system_design: 10 };
const roundOrder = ["hr", "coding", "system_design"] as const;

export function SetupForm() {
  const router = useRouter();
  const [form, setForm] = useState(emptySetup);
  const [saving, setSaving] = useState(false);

  const update = (field: keyof SetupData, value: string) =>
    setForm((current) => ({ ...current, [field]: value }));

  const toggleRound = (
    type: SetupData["rounds"][number]["type"],
    checked: boolean,
  ) =>
    setForm((current) => ({
      ...current,
      rounds: checked
        ? [...current.rounds, { type, minutes: defaultMinutes[type] }]
        : current.rounds.filter((round) => round.type !== type),
    }));

  const updateMinutes = (
    type: SetupData["rounds"][number]["type"],
    minutes: number,
  ) =>
    setForm((current) => ({
      ...current,
      rounds: current.rounds.map((round) =>
        round.type === type ? { ...round, minutes } : round,
      ),
    }));

  const totalMinutes = form.rounds.reduce(
    (total, round) => total + round.minutes,
    0,
  );

  const createInterview = async (startInVoice: boolean) => {
    if (!form.rounds.length) return;
    setSaving(true);
    try {
      const interview = await api.createInterview({
        ...form,
        mode: startInVoice ? "voice" : "text",
        rounds: [...form.rounds].sort(
          (left, right) =>
            roundOrder.indexOf(left.type) - roundOrder.indexOf(right.type),
        ),
      });
      router.push(
        `/interview/${interview.id}${startInVoice ? "?voice=1" : ""}`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to create interview",
      );
    } finally {
      setSaving(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void createInterview(false);
  };

  return (
    <main className="min-h-screen bg-muted/30 px-4 py-12 sm:py-20">
      <Card className="mx-auto w-full max-w-2xl">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Sparkles className="size-5" />
          </div>
          <CardTitle>Prepare your Onsite interview</CardTitle>
          <CardDescription>
            Add your own details. Onsite uses them to ground every round of the
            interview.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-5" onSubmit={submit}>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Your name">
                <Input
                  required
                  value={form.candidateName}
                  onChange={(event) => update("candidateName", event.target.value)}
                />
              </Field>
              <Field label="Target role">
                <Input
                  required
                  value={form.targetRole}
                  onChange={(event) => update("targetRole", event.target.value)}
                  placeholder="Software Engineer"
                />
              </Field>
            </div>
            <Field label="Company">
              <Input
                required
                value={form.company}
                onChange={(event) => update("company", event.target.value)}
              />
            </Field>
            <Field label="Resume">
              <Textarea
                required
                value={form.resume}
                onChange={(event) => update("resume", event.target.value)}
                placeholder="Paste your resume text"
                className="min-h-36"
              />
            </Field>
            <Field label="Job description">
              <Textarea
                required
                value={form.jobDescription}
                onChange={(event) => update("jobDescription", event.target.value)}
                placeholder="Paste the job description"
                className="min-h-36"
              />
            </Field>
            <div className="grid gap-3 rounded-lg border p-4">
              <div>
                <Label>Rounds</Label>
                <p className="text-sm text-muted-foreground">
                  {form.rounds.length} rounds &middot; {totalMinutes} min total
                </p>
              </div>
              {roundOrder.map((type) => {
                const round = form.rounds.find((item) => item.type === type);
                return (
                  <div className="flex items-center gap-3" key={type}>
                    <Checkbox
                      checked={Boolean(round)}
                      onCheckedChange={(checked) =>
                        toggleRound(type, checked === true)
                      }
                      id={`round-${type}`}
                    />
                    <Label className="flex-1" htmlFor={`round-${type}`}>
                      {roundLabels[type]}
                    </Label>
                    <Input
                      aria-label={`${roundLabels[type]} minutes`}
                      className="w-20"
                      disabled={!round}
                      min={5}
                      max={90}
                      type="number"
                      value={round?.minutes ?? defaultMinutes[type]}
                      onChange={(event) =>
                        updateMinutes(
                          type,
                          Math.min(90, Math.max(5, Number(event.target.value) || 5)),
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                type="submit"
                variant="outline"
                disabled={saving || !form.rounds.length}
              >
                {saving && <LoaderCircle className="size-4 animate-spin" />}
                Start text interview
              </Button>
              <Button
                type="button"
                disabled={saving || !form.rounds.length}
                onClick={() => void createInterview(true)}
              >
                {saving ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Mic className="size-4" />
                )}
                Start voice interview
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
