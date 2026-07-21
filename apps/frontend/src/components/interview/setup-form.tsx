"use client";

import {
  forwardRef,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Mic, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api, type SetupData } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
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

const sampleSetup: SetupData = {
  candidateName: USER_NAME,
  targetRole: TARGET_ROLE,
  company: Company_Name,
  resume: User_Resume,
  jobDescription: Job_description,
  rounds: [
    { type: "hr", minutes: 30 },
    { type: "coding", minutes: 45 },
    { type: "system_design", minutes: 45 },
  ],
};

const roundLabels = {
  hr: "HR",
  coding: "Coding",
  system_design: "System design",
};

const defaultMinutes = { hr: 30, coding: 45, system_design: 45 };
const roundOrder = ["hr", "coding", "system_design"] as const;

export type SetupFormHandle = {
  scrollToForm: () => void;
  startSampleInterview: () => void;
};

export const SetupForm = forwardRef<SetupFormHandle>(
  function SetupForm(_, ref) {
    const router = useRouter();
    const formRef = useRef<HTMLElement>(null);
    const [form, setForm] = useState<SetupData>({
      candidateName: "",
      targetRole: "",
      company: "",
      resume: "",
      jobDescription: "",
      rounds: [
        { type: "hr", minutes: 30 },
        { type: "coding", minutes: 45 },
        { type: "system_design", minutes: 45 },
      ],
    });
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

    const createInterview = async (setup: SetupData = form) => {
      if (!setup.rounds.length) return;

      setSaving(true);
      try {
        const interview = await api.createInterview({
          ...setup,
          mode: "voice",
          rounds: [...setup.rounds].sort(
            (left, right) =>
              roundOrder.indexOf(left.type) - roundOrder.indexOf(right.type),
          ),
        });
        router.push(`/interview/${interview.id}?voice=1`);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Unable to create interview",
        );
      } finally {
        setSaving(false);
      }
    };

    const startSampleInterview = () => {
      setForm(sampleSetup);
      void createInterview(sampleSetup);
    };

    useImperativeHandle(ref, () => ({
      scrollToForm: () =>
        formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
      startSampleInterview,
    }));

    const totalMinutes = form.rounds.reduce(
      (total, round) => total + round.minutes,
      0,
    );

    return (
      <section className="w-full scroll-mt-8" id="setup" ref={formRef}>
        <div className="w-full">
          <Card className="border-white/10 bg-white/[0.04] text-white shadow-2xl shadow-black/30 backdrop-blur">
            <CardHeader className="gap-3 pb-6">
              <div className="flex size-10 items-center justify-center rounded-xl bg-cyan-200 text-black shadow-sm shadow-cyan-200/20">
                <Sparkles className="size-5" />
              </div>
              <div className="space-y-2">
                <CardTitle className="text-2xl text-white">
                  Set up your practice interview
                </CardTitle>
                <CardDescription className="leading-6 text-white/55">
                  Add your real context so every question, test, and coaching
                  note is specific to you.
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-8"
                onSubmit={(event) => event.preventDefault()}
              >
                <section
                  className="space-y-4"
                  aria-labelledby="candidate-details"
                >
                  <div className="flex items-center justify-between gap-4">
                    <h2
                      className="text-sm font-semibold text-white"
                      id="candidate-details"
                    >
                      Your context
                    </h2>
                    <Button
                      className="border-white/15 bg-white/[0.04] text-white hover:bg-white/10 hover:text-white"
                      onClick={() => setForm(sampleSetup)}
                      type="button"
                      variant="outline"
                    >
                      Fill sample
                    </Button>
                  </div>
                  <div className="grid gap-4 md:grid-cols-3">
                    <Field
                      hint="Used in your interviewer greeting."
                      label="Your name"
                    >
                      <Input
                        className="border-white/15 bg-black/20 text-white placeholder:text-white/30 focus-visible:border-cyan-200 focus-visible:ring-cyan-200"
                        placeholder="e.g. Alex Morgan"
                        required
                        value={form.candidateName}
                        onChange={(event) =>
                          update("candidateName", event.target.value)
                        }
                      />
                    </Field>
                    <Field hint="Sets the seniority bar." label="Target role">
                      <Input
                        className="border-white/15 bg-black/20 text-white placeholder:text-white/30 focus-visible:border-cyan-200 focus-visible:ring-cyan-200"
                        required
                        value={form.targetRole}
                        onChange={(event) =>
                          update("targetRole", event.target.value)
                        }
                        placeholder="Software engineer"
                      />
                    </Field>
                    <Field
                      hint="Calibrates the interview context."
                      label="Company"
                    >
                      <Input
                        className="border-white/15 bg-black/20 text-white placeholder:text-white/30 focus-visible:border-cyan-200 focus-visible:ring-cyan-200"
                        placeholder="e.g. Bramble Software"
                        required
                        value={form.company}
                        onChange={(event) =>
                          update("company", event.target.value)
                        }
                      />
                    </Field>
                  </div>
                </section>

                <section
                  className="space-y-4"
                  aria-labelledby="interview-material"
                >
                  <div>
                    <h2
                      className="text-sm font-semibold text-white"
                      id="interview-material"
                    >
                      Interview material
                    </h2>
                    <p className="mt-1 text-sm text-white/50">
                      This grounds every interviewer and your final report.
                    </p>
                  </div>
                  <Field
                    hint="Paste the text version of your resume."
                    label="Resume"
                  >
                    <Textarea
                      className="min-h-40 resize-y border-white/15 bg-black/20 text-white placeholder:text-white/30 focus-visible:border-cyan-200 focus-visible:ring-cyan-200"
                      required
                      value={form.resume}
                      onChange={(event) => update("resume", event.target.value)}
                      placeholder="Paste your resume text"
                    />
                  </Field>
                  <Field
                    hint="Paste the role description from the company."
                    label="Job description"
                  >
                    <Textarea
                      className="min-h-40 resize-y border-white/15 bg-black/20 text-white placeholder:text-white/30 focus-visible:border-cyan-200 focus-visible:ring-cyan-200"
                      required
                      value={form.jobDescription}
                      onChange={(event) =>
                        update("jobDescription", event.target.value)
                      }
                      placeholder="Paste the job description"
                    />
                  </Field>
                </section>

                <fieldset className="space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
                  <legend className="sr-only">Interview rounds</legend>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <Label className="text-base font-semibold text-white">
                        One continuous session
                      </Label>
                      <p className="mt-1 text-sm text-white/50">
                        Choose the rounds that share your interview clock.
                      </p>
                    </div>
                    <Badge
                      className="border border-cyan-200/20 bg-cyan-200/10 text-cyan-100 hover:bg-cyan-200/10"
                      variant="secondary"
                    >
                      {form.rounds.length} rounds, {totalMinutes} min total
                    </Badge>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {roundOrder.map((type) => {
                      const round = form.rounds.find(
                        (item) => item.type === type,
                      );
                      return (
                        <div
                          className="flex items-center gap-3 rounded-lg border border-white/10 bg-black/20 p-3"
                          key={type}
                        >
                          <Checkbox
                            checked={Boolean(round)}
                            id={`round-${type}`}
                            onCheckedChange={(checked) =>
                              toggleRound(type, checked === true)
                            }
                          />
                          <Label
                            className="flex-1 text-white/85"
                            htmlFor={`round-${type}`}
                          >
                            {roundLabels[type]}
                          </Label>
                          <Input
                            aria-label={`${roundLabels[type]} minutes`}
                            className="h-8 w-16 border-white/15 bg-white/[0.06] px-2 text-center text-white focus-visible:border-cyan-200 focus-visible:ring-cyan-200"
                            disabled={!round}
                            max={90}
                            min={2}
                            type="number"
                            value={round?.minutes ?? defaultMinutes[type]}
                            onChange={(event) =>
                              updateMinutes(
                                type,
                                Math.min(
                                  90,
                                  Math.max(2, Number(event.target.value) || 2),
                                ),
                              )
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="rounded-xl border border-cyan-200/15 bg-cyan-200/[0.06] px-4 py-3 text-sm leading-6 text-white/65">
                  A sample resume and a short three-round session are ready.
                  Press Start interview, or edit anything first.
                </div>

                <div className="flex justify-center">
                  <Button
                    className="h-11 w-full max-w-sm bg-cyan-200 text-black hover:bg-cyan-100"
                    disabled={saving || !form.rounds.length}
                    onClick={() => void createInterview()}
                    type="button"
                  >
                    {saving ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <Mic className="size-4" />
                    )}
                    Start interview
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      </section>
    );
  },
);

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Label className="text-white/90">{label}</Label>
        {hint ? <span className="text-xs text-white/40">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}
