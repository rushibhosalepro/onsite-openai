# Onsite

Onsite is an AI technical-interview tutor. It runs one continuous interview across behavioral, coding, and system-design rounds using the candidate's resume and target job description, then produces an evidence-based readiness report and a 7-day practice plan.

## What happens in an interview

1. The candidate enters their name, target role, company, resume, and job description at `/setup`.
2. Priya runs a behavioral round grounded in real resume claims and role fit.
3. Mateo runs a live coding round. He loads a structured problem, listens to the candidate's reasoning, can read the live Monaco editor and canvas, and runs real tests against the candidate's code.
4. Dana runs a system-design round and questions the architecture drawn on the shared canvas.
5. The server controls the clock and handoffs. After the final round, Onsite generates the readiness report and practice plan.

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

## Prerequisites

- Bun 1.3 or later
- Docker Desktop, for Postgres
- An OpenAI API key for the API agent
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

## License

MIT, 2026 Onsite.
