# Onsite — spec

Onsite turns your real resume and a target job description into the live technical
interview you're about to face. Audience: early-career engineers prepping for
technical interviews.

## The one loop (this is the demo)

Paste resume + JD → AI researches the company and reads your background → runs a
live 3-round interview tailored to you → gives light coaching while you work →
ends with an evidence-based readiness report + a focused 7-day practice plan.

## Rounds

1. HR / behavioral — probes the actual projects and claims on your resume.
2. Coding — live Monaco editor. The interviewer writes ITS OWN test harness around
   your solution and runs it, then discusses the real failures.
3. System design — Excalidraw canvas the AI can read and question.

## Architecture (orchestrator + sub-agents)

The system is a deterministic ORCHESTRATOR (plain server code, no LLM) that
manages a set of AGENTS (LLM-backed). The orchestrator owns the state machine,
the round plan, the clock, and every transition. Agents only decide what to say
and when their own goals are met, and even that is policed.

### The agents

- **Round sub-agents** — one per round type: HR, coding, system design. Each has:
  - a SKILL: its own prompt module defining persona, round objectives, scoring
    dimensions, hint policy, and workspace instructions. Skills are separate
    files so they can be tuned independently.
  - its own MEMORY: an isolated conversation (only its own round's messages).
    Sub-agents never see other rounds' raw transcripts; they receive a handoff
    BRIEFING composed from previous rounds' report summaries.
  - TOOLS (native tool calling): send_message, push_editor_task, run_code,
    read_workspace, end_round(report).
- **Planner** — turns the setup config (rounds + minutes) into the round plan.
- **Researcher** — runs at interview creation in the background (fire and forget):
  looks up the company's interview style, real past questions, and strictness
  bar (web_search tool), and writes a research brief onto the interview. Every
  sub-agent prompt injects this brief when it exists.
- **Reporter** — after the last round, synthesizes the final readiness report
  from the per-round reports (structured output), including the 7-day plan.

### What the orchestrator sends a sub-agent every turn

Each turn's context is assembled fresh by the orchestrator:

1. The skill prompt + candidate context (resume, JD, target role, seniority) +
   company research brief + handoff briefing.
2. The round's own transcript (its memory).
3. A WORKSPACE SNAPSHOT: current editor code (coding) or the canvas serialized
   to text — shapes, labels, A -> B arrows (system design), plus the last code
   run's real output if any.
4. A PACING NOTE: round elapsed vs planned minutes, interview elapsed vs total,
   and an instruction (keep going / start wrapping up / end NOW).
5. Any event instruction: stuck check-in, candidate clicked end, run output
   arrived, etc.

### Clock rules (enforced by the orchestrator, not the model)

| Round elapsed vs planned  | Rule                                             |
| ------------------------- | ------------------------------------------------ |
| < 50%                     | end_round is rejected; agent is told to continue |
| >= 50%                    | agent may end when its objectives are met        |
| >= 100%                   | pacing note says wrap up                         |
| >= 100% + max(2 min, 40%) | FORCED: retry demanding end_round, then coerce   |

These fire on every turn AND on silent check-ins, so time-based round switching
works even if the candidate never types.

### Grounding & seniority

- GROUNDING is the differentiator and must be visible. Questions are grounded in
  the candidate's resume, the job description, AND what this company actually
  asks (from the researcher). Not generic prompts.
- Target SENIORITY (junior/mid/senior/staff+) is inferred from the role title and
  JD; it calibrates question difficulty, hint budget, and the scoring bar. Agents
  may step difficulty up/down mid-round based on performance but always score
  against the target bar, and the final report says which level the candidate
  actually performed at.

### Reliability rules (learned the hard way)

- A round that ends without a structured report gets ONE recovery call ("send
  only the report") before any fallback stub is stored.
- An agent that refuses to end past the hard cap is coerced so the state machine
  always advances.
- Editor sync is flushed before any turn that references the workspace (no races
  between "run my code" and the debounced sync).
- Persist everything (interview, rounds, messages, workspace, reports, recording)
  so a refresh resumes.

### Eval harness

Scripted candidate personas (strong / weak / terse) are LLM-role-played through a
real in-process interview, then invariants are checked: interview completes,
every round has a structured report with scored dimensions, the final report
exists, and the recommendation direction matches the persona. This is how we
regression-test the interviewers themselves.

## Coding round — two ways to run code

- Candidate's Run button: executes the candidate's code directly in the sandbox
  and shows output in a panel. This does NOT call the AI model (fast, cheap,
  unlimited runs).
- Interviewer's `run_code` tool: the sub-agent submits the candidate's solution
  plus its own test harness; the server runs it and the agent reports the real
  pass/fail results to the candidate.
- Both paths share one sandbox: temp dir per run, hard timeout, output cap,
  MINIMAL env so candidate code never sees server secrets.

## Monitoring & recording

- Monitoring is workspace-based: chat activity, code-edit activity, and voice
  activity (VAD). No camera. Privacy-first.
- Stuck detection: if the candidate goes silent AND the workspace is idle for
  ~2 minutes, the interviewer auto-triggers a check-in. What it does depends on
  the round:
  - Coding / system design: assume they're thinking through the problem. Offer a
    graduated HINT that unblocks the next step, never the final answer ("what
    happens with an empty input?" not "use a hash map"). Repeated stuck-ness
    escalates the hint one level and gets noted in the report.
  - HR / behavioral: long silence usually means unprepared for that question.
    Acknowledge gently and offer to move to the next question ("no problem, we
    can come back to this one"), and note the skipped question in the report.
- Screen + microphone are recorded during the interview (getDisplayMedia +
  MediaRecorder in the browser). At the end the candidate can download the full
  session recording to review how they performed.

## Voice — how this maps onto LiveKit Agents

The orchestrator is still plain code (no LLM), but it lives in TWO places that
share one source of truth:

- The BACKEND owns interview state: rounds, clock (round started_at vs planned
  minutes), messages, workspace, reports. It exposes the tool endpoints and a
  `get_pacing` endpoint that answers: elapsed, remaining, may_end, must_end.
- The WORKER (apps/agent, LiveKit Agents on Node) owns the live session and does
  what the backend's state machine says: it swaps agents, injects instructions,
  and forces round ends.

Mechanics:

- One LiveKit room per interview. The worker gets the interviewId in job
  metadata, fetches interview context from the backend, and starts an
  AgentSession on the OpenAI REALTIME model (speech-to-speech: STT, TTS,
  VAD/turn detection, and barge-in built in; no separate STT/TTS vendors).
- Each round sub-agent is a LiveKit `Agent` instance (HRAgent, CodingAgent,
  SystemDesignAgent) constructed at handoff time from: its skill prompt +
  resume/JD + seniority + research brief + the handoff briefing fetched from
  the backend. Its tools (run_code, read_workspace, push_editor_task,
  end_round) are HTTP calls to the backend.
- ROUND HANDOFF: when the agent calls end_round(report) AND the backend says
  may_end, the worker persists the report, fetches the briefing, builds the
  next Agent, and calls `session.updateAgent(next)`. The new interviewer
  introduces itself in the same room. If the clock passes the hard cap and the
  agent hasn't ended, the worker injects a wrap-up instruction, then
  force-swaps anyway (coerced end, report recovered separately).
- PACING: a worker timer polls `get_pacing` and injects periodic pacing notes
  into the session, same content as text mode.
- STUCK DETECTION: VAD gives voice silence; the backend gives workspace
  idleness. Both for ~2 min → the worker injects the round-appropriate
  check-in (hint for coding/design, offer-to-skip for HR).
- The frontend joins the room with LiveKit React components (visualizer,
  captions, mute) next to the same workspace UI.
- TEXT MODE (phases 1-4, and the demo fallback if voice breaks) runs the same
  state machine fully in the backend with GPT-5.6 over the Responses API: same
  skills, same tools, same clock. Voice adds the worker on top; it never forks
  the logic.
- Fallback if Realtime becomes a blocker: LiveKit STT-LLM-TTS pipeline
  (e.g. Deepgram STT + GPT-5.6 + Cartesia TTS). Realtime is primary, this is
  plan B only.

## LLM usage (GPT-5.6 via OpenAI Responses API)

- Interviewer actions are NATIVE TOOLS: send_message, push_editor_task, run_code,
  read_workspace, end_round.
- Round reports and the final report use STRUCTURED OUTPUTS (json_schema) so they're
  always valid and renderable.
- Final report schema: per-round scores with evidence quotes, strengths, missed
  signals, suggested answer improvements, overall readiness, and a 7-day practice plan.

## Stack

turbo repo with bun

## Data model (sketch)

Interview(id, candidateName, targetRole, company, resume, jobDescription,
status, createdAt, researchBrief, finalReport, recordingUrl)
Round(id, interviewId, type, position, plannedMinutes, status, briefing, report,
startedAt, endedAt)
Message(id, interviewId, roundId, role, content, createdAt)
Workspace(interviewId, editorLanguage, editorCode, canvasScene, lastRun)

## Build phases (each independently runnable)

1. Text interview, one round, grounded in resume+JD, GPT-5.6 tool calling +
   structured report. Seed script with sample resume+JD. Runnable end to end.
2. Workspace: Monaco + Excalidraw, sync, workspace snapshot to the model,
   push_editor_task tool.
3. run_code: sandbox runner + tool + Run button. (The money shot.)
4. Orchestrator: 3 rounds, clock, handoff briefings, final report + practice plan page.
5. Voice: LiveKit + Realtime.
6. Polish: company research tool, screen + mic recording with download, readiness
   report styling, eval persona harness, landing copy, deploy demo.

## Out of scope for the hackathon

Auth, billing, employer/B2B dashboard, multi-file coding, camera proctoring.
