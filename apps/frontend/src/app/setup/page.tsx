import Link from "next/link";
import { ArrowLeft, CheckCircle2, Sparkles } from "lucide-react";
import { SetupForm } from "@/components/interview/setup-form";

export default function SetupPage() {
  return (
    <main className="min-h-screen overflow-hidden bg-[#07080a] px-5 py-8 text-white sm:px-8 sm:py-10">
      <div className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(circle_at_82%_18%,rgba(34,211,238,0.14),transparent_30%),radial-gradient(circle_at_18%_80%,rgba(139,92,246,0.1),transparent_34%)]" />
      <div className="mx-auto grid w-full max-w-7xl gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:gap-20">
        <section className="flex min-h-[26rem] flex-col justify-between py-2 lg:min-h-[calc(100vh-5rem)]">
          <div>
            <Link className="inline-flex items-center gap-2 text-sm text-white/55 transition-colors hover:text-white" href="/">
              <ArrowLeft className="size-4" />
              Back to Onsite
            </Link>
            <div className="mt-14">
              <span className="grid size-10 place-items-center rounded-xl bg-cyan-200 text-black"><Sparkles className="size-5" /></span>
              <p className="mt-7 text-xs font-medium uppercase tracking-[0.2em] text-cyan-200">Personalized practice</p>
              <h1 className="mt-4 max-w-md text-4xl font-semibold tracking-[-0.05em] sm:text-5xl">Bring the context. We will run the full interview.</h1>
              <p className="mt-5 max-w-md text-base leading-7 text-white/60">Your resume and job description shape every question, coding task, and piece of feedback.</p>
            </div>
          </div>

          <ul className="space-y-4 text-sm text-white/65">
            <SetupBenefit>One connected HR, coding, and system design session.</SetupBenefit>
            <SetupBenefit>Real tests against the code you write in the editor.</SetupBenefit>
            <SetupBenefit>Evidence-based scores and a focused practice plan.</SetupBenefit>
          </ul>
        </section>

        <section className="pb-10 lg:pt-8">
          <SetupForm />
        </section>
      </div>
    </main>
  );
}

function SetupBenefit({ children }: { children: React.ReactNode }) {
  return <li className="flex gap-3"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-cyan-200" />{children}</li>;
}
