# Onsite

Onsite is a realistic AI mock-interview application for technical candidates. It takes a resume and job description, then runs one continuous three-round interview: HR, live coding, and system design. The result is a detailed readiness report based on what the candidate actually said, wrote, and designed.

## Build Week submission

- **Repository:** [github.com/rushibhosalepro/onsite-openai](https://github.com/rushibhosalepro/onsite-openai)
- **Track:** Education
- **OpenAI products:** Codex, GPT-5.6, and OpenAI Realtime

If the repository is made private for submission, grant access to `testing@devpost.com` and `build-week-event@openai.com`.

## What happens in an interview

1. The candidate enters their name, target role, company, resume, and job description at `/setup`.
2. Priya runs a behavioral round grounded in real resume claims and role fit.
3. Mateo runs a live coding round. He loads a structured problem, listens to the candidate's reasoning, can read the live Monaco editor and canvas, and runs real tests against the candidate's code.
4. Dana runs a system-design round and questions the architecture drawn on the shared canvas.
5. The server controls the clock and handoffs. After the final round, Onsite generates a readiness report with per-dimension evidence, strengths, concerns, and a focused 7-day practice plan.

Voice is the primary interview experience. The voice worker uses LiveKit and OpenAI Realtime. Workspace updates send the current code and canvas together so Mateo can discuss both surfaces in the same turn.

## Architecture

```
apps/frontend   Next.js interview setup, voice room, Monaco editor, canvas, report
       |
       | HTTP and LiveKit room data
       v
apps/api        Express orchestrator, Prisma persistence, round agents, code runner
       |
       | LiveKit dispatch and authenticated worker API
       v
apps/agent      LiveKit voice worker with OpenAI Realtime
       |
       v
Postgres        interviews, rounds, messages, workspace, reports
```

The API owns the state machine, timers, and round transitions. Each round agent has an isolated skill and conversation memory. The coding runner executes code in a restricted temporary environment with a timeout and a minimal environment.

## How Codex and GPT-5.6 are used

### Codex

Codex was used as the implementation partner for the product. It helped build and refine the full monorepo, including:

- The three-round interview flow, server-owned clock, handoffs, and Prisma persistence.
- The isolated Priya, Mateo, and Dana agent skills and their round-specific tool contracts.
- The LiveKit voice worker, Realtime turn-taking, and the shared code and canvas workspace protocol.
- The Next.js interview room, Monaco editor, Excalidraw canvas, report UI, and setup flow.
- Type-checking, debugging voice-session logs, and maintaining this README.

### GPT-5.6

GPT-5.6 powers the server-side interview agents through the OpenAI Responses API. Each agent receives the candidate context, its own round memory, the current workspace, a handoff briefing, and the server pacing note. GPT-5.6 uses native tool calls to:

- Send interviewer messages and load a coding problem into the editor.
- Read the candidate workspace and run a real test harness against submitted code.
- End a round with structured scores, strengths, concerns, and a summary.
- Generate the final readiness report and 7-day practice plan from evidence across all rounds.

The OpenAI Realtime model powers the spoken LiveKit session. It uses server-side turn detection while the API remains the authority for timing and transitions.

## Prerequisites

- Bun 1.3 or later
- Docker Desktop, for Postgres
- An OpenAI API key with GPT-5.6 access for the API agents
- An OpenAI Realtime API key, LiveKit project URL, API key, and API secret for voice

## Local setup

Run these commands from the repository root in PowerShell.

```powershell
bun install
docker compose up -d

Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/agent/.env.example apps/agent/.env
```

Set the required values in the two `.env` files.

| File | Required values |
| --- | --- |
| `apps/api/.env` | `OPENAI_API_KEY`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `AGENT_API_SECRET` |
| `apps/agent/.env` | `OPENAI_REALTIME_API_KEY`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `AGENT_API_URL`, `AGENT_API_SECRET` |

`AGENT_API_SECRET` must be the same in both files. The frontend uses `http://localhost:3001` by default. Set `NEXT_PUBLIC_API_URL` only when the API is hosted elsewhere.

Create the Prisma client and database schema:

```powershell
Push-Location apps/api
bun run prisma:generate
bun run prisma:migrate
Pop-Location
```

Start the application processes in separate terminals:

```powershell
# Terminal 1, API
Push-Location apps/api
bun run dev

# Terminal 2, frontend
Push-Location apps/frontend
bun run dev

# Terminal 3, voice worker
Push-Location apps/agent
bun run dev
```

Open [http://localhost:3000](http://localhost:3000), select **Start with your resume**, or use the sample flow. Start a voice interview from setup. Restart the voice worker after changing files under `apps/agent`.

## Coding-round contract

Mateo follows this sequence:

1. Introduces the round naturally and sets the expectation that reasoning comes before implementation.
2. Pushes one practical problem with a clear problem statement, function signature, input, output, constraints, examples, starter code, and visible test cases.
3. Invites the candidate to explain their first intuition, edge cases, and optional canvas sketch.
4. Uses the latest editor code and canvas drawing as the source of truth for questions.
5. When the candidate asks to test or says they are done, runs one real test harness and reports its actual result.
6. Covers remaining complexity, correctness, and communication objectives, then wraps up and requests the server transition.

## Verification

Run type checks before committing:

```powershell
Push-Location apps/api
bunx tsc --noEmit
Pop-Location

Push-Location apps/frontend
bunx tsc --noEmit
Pop-Location

Push-Location apps/agent
bunx tsc --noEmit
Pop-Location
```

For a manual voice test, start a Coding round, draw a small approach on the canvas, edit the function in Monaco, then ask Mateo to review or test it. The worker log should show one combined workspace snapshot with both `codeLength` and `canvasLength`.

## Project layout

```
apps/
  api/        Express API, orchestrator, Prisma repository, agents, code runner
  frontend/   Next.js setup, interview room, report
  agent/      LiveKit and OpenAI Realtime voice worker
specs/        Product and architecture documentation
```

## Product principles

- The interview is grounded in the candidate's actual resume and job description.
- The server, not the model, owns the interview clock and every round transition.
- Coding feedback is based on the live code, visible test cases, and real sandbox output.
- System-design questions are based on the candidate's actual canvas components and arrows.
- Every completed interview persists, so a refresh can resume the session.

## License

MIT, 2026 Onsite.
