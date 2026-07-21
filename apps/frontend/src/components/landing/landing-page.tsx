"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Mic, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api, type SetupData } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { VoiceInterviewPreview } from "@/components/landing/voice-interview-preview";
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
    { type: "hr", minutes: 2 },
    { type: "coding", minutes: 3 },
    { type: "system_design", minutes: 3 },
  ],
};

export function LandingPage() {
  const router = useRouter();
  const [startingDemo, setStartingDemo] = useState(false);
  const [starting, setStarting] = useState(false);

  const startSampleInterview = async () => {
    setStartingDemo(true);
    try {
      const interview = await api.createInterview({
        ...sampleSetup,
        mode: "voice",
      });
      router.push(`/interview/${interview.id}?voice=1`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to start the interview",
      );
      setStartingDemo(false);
    }
  };

  const startInterview = async () => {
    setStarting(true);
    try {
      router.push(`/setup`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to start the interview",
      );
      setStarting(false);
    }
  };

  return (
    <main className="min-h-screen bg-muted/30">
      <div className="mx-auto grid min-h-screen max-w-6xl items-center gap-12 px-4 py-12 sm:px-6 lg:grid-cols-[0.95fr_1.05fr] lg:gap-16">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <span className="flex size-7 items-center justify-center rounded-lg bg-violet-600 text-white">
              <Sparkles className="size-3.5" />
            </span>
            Onsite
          </div>

          <h1 className="mt-7 text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
            Your entire technical onsite, simulated.
          </h1>
          <p className="mt-4 text-lg leading-8 text-muted-foreground">
            One session, three interviewers: a behavioral round, a live coding
            round where the interviewer actually runs your code, and a system
            design round on a whiteboard it can read. You leave with a scored
            report and a seven day plan.
          </p>

          <div className="mt-8 gap-8 space-x-8">
            <Button
              className="h-12 border border-violet-800 bg-transparent px-6 text-white transition-all hover:-translate-y-0.5 hover:bg-violet-700 hover:shadow-lg hover:shadow-violet-500/30"
              disabled={startingDemo}
              onClick={() => void startSampleInterview()}
              type="button"
            >
              {startingDemo ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Mic className="size-4" />
              )}
              Start quick demo
            </Button>

            <Button
              className="h-12 bg-violet-600 px-6 text-white transition-all hover:-translate-y-0.5 hover:bg-violet-700 hover:shadow-lg hover:shadow-violet-500/30"
              disabled={starting}
              onClick={() => void startInterview()}
              type="button"
            >
              {starting ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Mic className="size-4" />
              )}
              Start interview
            </Button>
          </div>

          <p className="mt-4 text-sm text-muted-foreground">
            A sample resume and job description are pre-filled. It launches a
            real interview in about ten seconds.
          </p>
        </div>

        <VoiceInterviewPreview />
      </div>
    </main>
  );
}
