"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Sparkles } from "lucide-react";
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
};
export function SetupForm() {
  const router = useRouter();
  const [form, setForm] = useState(emptySetup);
  const [saving, setSaving] = useState(false);
  const update = (field: keyof SetupData, value: string) =>
    setForm((current) => ({ ...current, [field]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const interview = await api.createInterview(form);
      router.push(`/interview/${interview.id}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to create interview",
      );
    } finally {
      setSaving(false);
    }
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
                  onChange={(event) =>
                    update("candidateName", event.target.value)
                  }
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
                onChange={(event) =>
                  update("jobDescription", event.target.value)
                }
                placeholder="Paste the job description"
                className="min-h-36"
              />
            </Field>
            <Button className="w-full" type="submit" disabled={saving}>
              {saving && <LoaderCircle className="size-4 animate-spin" />}Start
              interview
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
