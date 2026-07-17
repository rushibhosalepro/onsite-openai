# Onsite

**A personal AI tutor that runs a real technical interview, then teaches you from it.**

Onsite turns your actual resume and a target job description into the live interview
you are about to face, then coaches you through it and hands you an evidence-based
readiness report with a 7-day practice plan built from your own gaps.

Built for OpenAI Build Week with Codex and GPT-5.6. Track: Education.

> Live demo: _add deployed URL_
> Demo video (under 3 min): _add YouTube link_
> Built with Codex, session ID: _add /feedback session ID_

---

## The problem it solves

Students and early-career engineers are taught to code. They are almost never
taught to prove it under interview pressure. The gap between "I understand this"
and "I can demonstrate this to a stranger, out loud, on a clock" is where good
candidates fail, and no course covers it.

Onsite is that missing practice. It is a tutor that puts you through an authentic
performance and teaches you from what actually happened, not a quiz with a score.

## What it does (one loop)

1. **Paste your resume and a job description.** Onsite reads your real background
   and researches how that company actually interviews.
2. **Sit a live three-round interview, tailored to you.**
   - **HR / behavioral** probes the real projects and claims on your resume.
   - **Coding** runs in a live Monaco editor. The interviewer writes its own test
     harness around your solution, runs it, and discusses the real failures.
   - **System design** happens on a canvas the AI can read and question.
3. **Get coached while you work.** Go quiet and stuck, and the interviewer offers a
   graduated hint that unblocks the next step, never the final answer.
4. **Finish with a readiness report.** Per-round scores backed by evidence quotes,
   the signals you missed, better answers, and a focused **7-day practice plan**
   generated from your own demonstrated gaps.

## Why this is education, not just interview prep

Onsite is built on how people actually learn a skill:

- **Authentic assessment.** It measures what you can do in a real performance, the
  gold standard over multiple-choice testing.
- **Personalized curriculum.** The 7-day plan is adaptive study, built from your
  gaps, not a generic checklist.
- **Formative feedback with evidence.** Every note quotes what you said, names the
  miss, and shows a stronger answer.
- **Scaffolding, not answers.** Graduated hints ("what happens with an empty
  input?" rather than "use a hash map") are Socratic teaching, not spoon-feeding.

It serves CS students, bootcamp graduates, and self-taught learners closing the gap
between what school teaches and what the world tests.

## How GPT-5.6 is used

- **Native tool calling** drives every interviewer action: `send_message`,
  `push_editor_task`, `read_workspace`, `run_code`, `end_round`.
- **Structured outputs (json_schema)** make the round reports and final readiness
  report always valid and renderable.
- **Realtime (speech-to-speech)** powers the optional voice interview through
  LiveKit, with turn detection and barge-in built in.
- A deterministic orchestrator owns the clock and every round transition. The model
  decides what to say and when its goals are met; it never owns timing. This keeps
  the interview reliable instead of at the mercy of the model.

## How Codex built it

Onsite was built with **Codex and GPT-5.6**. Codex acted as the implementation
partner across the orchestrator, the isolated round sub-agents, the code sandbox,
and the Prisma persistence layer, working from the specs in
[`specs/onsite.md`](specs/onsite.md) and [`specs/REBUILD_GUIDE.md`](specs/REBUILD_GUIDE.md).

Core-functionality Codex session ID: _add /feedback session ID here_.

## Architecture

```
Frontend (Next.js + shadcn + Monaco + Excalidraw)
        |  HTTP
        v
Orchestrator (plain server code, no LLM)
  owns: round plan, clock, state machine, every transition
        |  builds each turn's context, calls the model
        v
Round sub-agents (GPT-5.6, one per round)
  HR . Coding . System Design
  each has: its own skill (prompt module), its own isolated memory,
            native tools, and a handoff briefing from prior rounds
        |
        |-- Code sandbox: runs candidate code + the interviewer's own tests,
        |   temp dir per run, hard timeout, stripped env (no secrets leak)
        v
Reporter (GPT-5.6, structured output)
  per-round scores + evidence + the 7-day practice plan
        |
        v
Postgres (Prisma) - everything persists, a refresh resumes the interview
```

Optional voice layer: a LiveKit Agents worker (`apps/agent`) runs the same state
machine over the OpenAI Realtime model. Text mode is the default and needs no
LiveKit setup.

## Quickstart

Prerequisites: [Bun](https://bun.sh) 1.3+, Docker (for Postgres), and an OpenAI API
key with GPT-5.6 access.

```sh
# 1. Install
bun install

# 2. Start Postgres
docker compose up -d

# 3. Configure the backend
cp apps/api/.env.example apps/api/.env
# then edit apps/api/.env and set:
#   OPENAI_API_KEY="sk-..."
#   OPENAI_MODEL="gpt-5.6"
#   DATABASE_URL stays as the docker-compose default

# 4. Create the database schema
cd apps/api && bun run prisma:migrate && cd ../..

# 5. Run everything (api on :3001, frontend on :3000)
bun dev
```

Open http://localhost:3000, paste a resume and job description (or click **Fill
sample**), and start the interview. Refreshing the page resumes exactly where you
were.

> Frontend talks to the API via `NEXT_PUBLIC_API_URL` (defaults to
> `http://localhost:3001`). Set it only if you host the API elsewhere.

### Try it in 60 seconds (sample data)

No resume handy? Use this so you can run the full loop immediately:

- **Target role:** Backend Engineer
- **Company:** Stripe
- **Resume:** "Final-year CS student. Built a URL shortener in Node and Postgres
  handling 2M redirects, a React expense tracker, and a class project implementing
  a key-value store with an LRU cache. Comfortable with data structures, REST APIs,
  and basic system design."
- **Job description:** "Backend Engineer, early career. Strong data structures,
  API design, and the ability to reason about scale. Bonus: databases and caching."

The HR interviewer should open by asking about a specific project above, that
grounding is the whole point.

### Optional: voice interview

Voice runs through LiveKit and the OpenAI Realtime model. Set `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `AGENT_API_SECRET` in `apps/api/.env`,
then run the worker in `apps/agent`. Text mode works fully without any of this.

## Project structure

```
apps/
  api/        Express + Bun backend: orchestrator, sub-agents, skills,
              code runner, reporter, Prisma persistence
  frontend/   Next.js + shadcn: setup page, interview room (chat + Monaco +
              Excalidraw), readiness report
  agent/      LiveKit voice worker (optional)
packages/     shared config (eslint, typescript, ui)
specs/        product + architecture specs, submission plan
```

## Design principles

- **No mocks.** Real GPT-5.6 calls only. A missing API key fails loudly with a
  clear error, never a canned reply or fake score.
- **The server owns the clock.** Round timing and transitions are deterministic.
- **Sub-agents are isolated.** Each round has its own memory and skill; rounds share
  context only through short handoff briefings.
- **Everything persists.** Interviews, rounds, messages, workspace, and reports live
  in Postgres so a refresh resumes the session.

## License

[MIT](LICENSE) (c) 2026 Rushikesh Bhosale
