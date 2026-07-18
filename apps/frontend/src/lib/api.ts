export type Round = {
  id: string;
  type: "hr" | "coding" | "system_design";
  position: number;
  plannedMinutes: number;
  status: "pending" | "active" | "completed";
  startedAt: string | null;
  endedAt: string | null;
};
export type Message = {
  id: string;
  role: "interviewer" | "candidate";
  content: string;
  createdAt: string;
};
export type SampleTest = {
  name: string;
  input: string;
  expectedOutput: string;
  code: string;
};
export type SampleTestResult = {
  name: string;
  input: string;
  expectedOutput: string;
  actualOutput: string;
  passed: boolean;
  error?: string;
};
export type Workspace = {
  editorLanguage: string;
  editorCode: string;
  problemTitle: string | null;
  problemStatement: string | null;
  canvasScene: unknown[];
  sampleTests: SampleTest[] | null;
  lastRun: {
    stdout?: string;
    stderr?: string;
    ok?: boolean;
    exitCode?: number | null;
    durationMs?: number;
    timedOut?: boolean;
  } | null;
};
export type FinalReport = {
  overallReadiness: "ready" | "almost" | "not_yet";
  summary: string;
  perRound: Array<{
    round: string;
    scores: Record<string, number>;
    evidence: string;
  }>;
  strengths: string[];
  gaps: string[];
  sevenDayPlan: Array<{ day: number; focus: string }>;
};
export type Interview = {
  id: string;
  candidateName: string;
  targetRole: string;
  company: string;
  status: "active" | "completed";
  rounds: Round[];
  messages: Message[];
  workspace: Workspace | null;
};
export type RoundSelection = {
  type: "hr" | "coding" | "system_design";
  minutes: number;
};
export type SetupData = {
  candidateName: string;
  targetRole: string;
  company: string;
  resume: string;
  jobDescription: string;
  rounds: RoundSelection[];
  mode?: "text" | "voice";
};
export type LiveKitToken = { token: string; url: string; room: string };
const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
async function request<T>(path: string, init?: RequestInit) {
  const response = await fetch(`${baseUrl}${path}`, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "Request failed");
  return body as T;
}
export const api = {
  createInterview: (data: SetupData) =>
    request<Interview>("/api/interviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  getInterview: (id: string, options?: { voice?: boolean }) =>
    request<Interview>(
      `/api/interviews/${id}${options?.voice ? "?voice=1" : ""}`,
    ),
  sendMessage: (id: string, content: string) =>
    request<{ messages: Message[]; workspace: Workspace; rounds: Round[] }>(
      `/api/interviews/${id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      },
    ),
  saveWorkspace: (id: string, workspace: Partial<Workspace>) =>
    request<Workspace>(`/api/interviews/${id}/workspace`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(workspace),
    }),
  runTests: (id: string, code: string, language: string) =>
    request<{ results: SampleTestResult[] }>(`/api/interviews/${id}/run-tests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, language }),
    }),
  runCode: (id: string, code: string, language: string) =>
    request<Workspace["lastRun"]>(`/api/interviews/${id}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, language }),
    }),
  createLiveKitToken: (id: string) =>
    request<LiveKitToken>(`/api/interviews/${id}/livekit-token`, {
      method: "POST",
    }),
  finishInterview: (id: string) =>
    request<FinalReport>(`/api/interviews/${id}/end`, { method: "POST" }),
  getReport: (id: string) =>
    request<FinalReport>(`/api/interviews/${id}/report`),
};
