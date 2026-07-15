# Onsite — agent rules (read before any change)

This is a Bun + Turborepo monorepo. Onsite runs a candidate's real technical
interview (HR + coding + system design) grounded in their resume, the job
description, and the target company.

## Read these first
- `specs/REBUILD_GUIDE.md` — current status, what is wrong, and what to build next.
- `specs/onsite.md` — full product + architecture spec.
Follow both. When in doubt, ask before diverging.

## Monorepo layout (NEVER create source files in the repo root)
- `apps/api` — Express + Bun backend: orchestrator, sub-agents, tools, Prisma.
- `apps/frontend` — Next.js + shadcn/ui frontend.
- `apps/agent` — LiveKit voice worker (later; do not build yet).
- `packages/*` — shared config only.
All new code goes inside the correct `apps/*` package. If you are about to write a
file to the repo root, stop: it belongs under an app.

## Hard rules
- NO mock or demo code. No canned interviewer replies, no fake reports, no
  "demo mode" fallbacks. If `OPENAI_API_KEY` is missing, fail loudly with a clear
  error. Real GPT-5.6 calls only.
- The SERVER (orchestrator) owns the interview state machine and the clock. The
  LLM never owns timing or round transitions.
- Sub-agents are isolated: each round has its own memory (only its messages) and
  its own skill file. Rounds share context only through short handoff briefings.
- Persist everything with Prisma/Postgres so a refresh resumes the interview.
- Frontend uses shadcn/ui + Tailwind utilities. Do not invent a bespoke CSS class
  system.
- No em dashes in any output (code comments, UI copy, docs, commit messages). Use
  commas, periods, or parentheses.

## Working style
- Build in small, testable steps. After each step, say what to test.
- Do not silently rewrite large areas; explain the plan first for anything beyond
  a single file.
- Match GPT-5.6 usage to the judging criteria: native tool calling for interviewer
  actions, structured outputs (json_schema) for reports.
