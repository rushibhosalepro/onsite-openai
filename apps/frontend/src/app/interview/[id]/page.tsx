import { InterviewShell } from "@/components/interview/interview-shell";

export default async function InterviewPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <InterviewShell interviewId={id} />; }
