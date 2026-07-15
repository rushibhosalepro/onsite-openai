# Onsite — Rebuild Guide (read this fully before writing code)

This is the source of truth for what to fix. Read it top to bottom, then read
`specs/onsite.md` for the product/architecture detail. Do not start coding until
you have a plan that matches BOTH files.

---

## 0. Where we are right now (honest status)

The current code is a MOCKED single-round prototype. It demos, but almost nothing
in it matches the real design. It must be largely rebuilt, not patched.

What exists today:
- `apps/api` (Express on Bun) with an in-memory `Map` store, one behavioral
  interviewer, hardcoded questions, hardcoded starter code, and a fake report.
- `apps/frontend` (Next.js) with a single `page.tsx` that holds all state, a
  "demo mode" with canned replies, hand-written CSS classes, and NO shadcn.

We are at **Phase 0**. The goal of this pass is to reach a real **Phase 1 + the
correct app shell**: real orchestrator + sub-agents, real rounds, real GPT-5.6
tool calling, and the two screens laid out exactly as described below. No mocks.

---

## 1. Misalignments to fix (every one of these is wrong today)

### Backend
1. **In-memory `Map` store** (`store/interviewStore.ts`). The repo was scaffolded
   with Prisma + Postgres (Docker) and it was thrown away. Restore it: persist
   interviews, rounds, messages, workspace, reports via Prisma. A refresh must
   resume the interview.
2. **No orchestrator.** There is no state machine, no clock, no round plan, no
   transitions. This is the core of the product and it is missing.
3. **No sub-agents.** There is ONE generic behavioral interviewer. We need three
   round sub-agents (HR, coding, system design), each with its own memory
   (isolated conversation) and its own skill (prompt module).
4. **No rounds at all.** The `Interview` type has no rounds array, no round types,
   no per-round status/timing. Everything is single-round.
5. **Mock code everywhere, delete all of it:**
   - `mockReply()` in `interviewerService.ts`
   - hardcoded first message in `createInterview()` (domain/interview.ts)
   - hardcoded `starterCode` (`firstUnique`) in domain/interview.ts
   - `createReport()` returns fake scores (`2 + answerCount`, `ownership: 3`...)
   - `config.model` falling back to `"mock"`; the `!config.openaiApiKey` branch
   - Missing API key must be a clear ERROR, never a silent mock.
6. **Report is not model-generated.** It must come from a Reporter using STRUCTURED
   OUTPUTS (json_schema), not hand-built numbers.
7. **JavaScript only.** `editorLanguage` is hardcoded `"javascript"` and the runner
   only runs JS. Support at least TypeScript + JavaScript + Python (detect python).
8. **No grounding beyond a prompt dump.** Resume + JD are stuffed into one system
   prompt. There is no company research, no seniority calibration, no per-round
   objectives.
9. **Dependencies stripped.** `apps/api/package.json` only has `express`. It needs:
   `@prisma/client`, `prisma`, `pg`, `@prisma/adapter-pg`, `cors`, `ws`, `dotenv`,
   `openai` (or keep raw fetch, your call), plus types.

### Frontend
10. **No routing.** Everything is one `page.tsx` switching a `stage` variable. We
    need a real `/` setup page and a real `/interview/[id]` page.
11. **No shadcn.** `package.json` has no shadcn, there is no `components/ui`, no
    `components.json`, no `cn()` util. The user asked for shadcn. Install and use it.
12. **Hand-written CSS + a fake "demo mode".** `setup-screen`, `interview-room`,
    `workspace` use custom classes (`setup-grid`, `shell`, `eyebrow`...) and a
    `mode: "demo"` path with `demoReply()` and `fallbackReport`. Delete the demo
    mode and the custom CSS. Use shadcn + Tailwind utilities only.
13. **Wrong interview layout.** Current layout does not match the target (see §4).

---

## 2. Target architecture (short recap, full detail in onsite.md)

- **Orchestrator** = plain server code (NO LLM). Owns the round plan, the clock,
  and every transition. Enforces timing. Sub-agents never own the clock.
- **Sub-agents** = one per round (HR, coding, system_design). Each has:
  - its own SKILL (a prompt module: persona, objectives, scoring dimensions, hint
    policy) as a separate file.
  - its own MEMORY (only its round's messages). Rounds do not see each other's raw
    transcripts; they receive a short handoff BRIEFING from prior rounds.
  - TOOLS via GPT-5.6 native tool calling: send_message, push_editor_task,
    run_code, read_workspace, end_round.
- **Reporter** = after the last round, synthesizes the final report (structured
  output) with per-dimension scores + evidence + a 7-day practice plan.
- **Researcher** (can come later) = looks up the company's interview style; brief
  is injected into every sub-agent prompt.
- **Persistence**: Prisma + Postgres. Everything resumes on refresh.

Folders (keep these names):
- `apps/api` — Express + Bun backend (orchestrator, agents, runner, Prisma)
- `apps/frontend` — Next.js + shadcn
- `apps/agent` — LiveKit voice worker (LATER, do not build yet)

---

## 3. Backend — what to build (this pass)

### 3a. Data model (Prisma / Postgres)
```
Interview  id, candidateName, targetRole, company, resume, jobDescription,
           status(active|completed), createdAt, researchBrief?, finalReport?(json)
Round      id, interviewId, type(hr|coding|system_design), position,
           plannedMinutes, status(pending|active|completed), briefing,
           report?(json), startedAt?, endedAt?
Message    id, interviewId, roundId, role(interviewer|candidate), content, createdAt
Workspace  interviewId(unique), editorLanguage, editorCode, canvasScene(json),
           lastRun?(json)
```

### 3b. Round plan + clock
- On interview create: build a plan of 3 rounds (hr, coding, system_design) with
  default minutes (e.g. 8 / 12 / 10 for a short demo). Activate round 1.
- The orchestrator computes, each turn: round elapsed vs planned minutes.
  - < 50%: reject end_round, tell the agent to continue.
  - >= 50%: agent may end_round when its objectives are met.
  - >= 100%: pacing note says wrap up.
  - >= 100% + max(2min, 40%): force the round to end.
- When a round ends: persist its report, compose the next round's briefing from
  prior reports, activate the next round, and have the new sub-agent introduce
  itself. After the last round: run the Reporter, mark interview completed.

### 3c. Sub-agents and skills
- One skill file per round, e.g. `agents/skills/hr.ts`, `coding.ts`,
  `systemDesign.ts`. Each exports its persona + objectives + scoring dimensions +
  hint policy as a prompt string builder.
- Each sub-agent turn is built by the orchestrator from: skill prompt + candidate
  context (name, role, company, resume, JD) + research brief (if any) + handoff
  briefing + THIS round's messages + a workspace snapshot + a pacing note.
- GREETING: when a round starts, the sub-agent introduces itself with a human
  name and states the round, e.g. "Hi, I'm Priya and I'll be taking your {role}
  interview. Let's start with..." Give each round a different interviewer name.

### 3d. Tools (GPT-5.6 native tool calling, Responses API)
- send_message(content)
- push_editor_task(task, language?, starterCode?) — loads a problem into the editor
- read_workspace() — returns current code / canvas / last run
- run_code(code, language) — runs in the sandbox, returns real stdout/stderr
- end_round(report) — report must match the round report json schema
Use structured outputs for the report so it is always valid.

### 3e. Code runner (two paths, one sandbox)
- Candidate Run button: `POST /api/interviews/:id/run` runs the editor code in the
  sandbox and returns output. NO LLM call.
- Agent run_code tool: same sandbox, called by the coding sub-agent with the
  candidate's code + its own tests.
- Sandbox rules: temp dir per run, hard timeout (~5s), output cap, MINIMAL env
  (candidate code must never see OPENAI_API_KEY or any secret). Keep the existing
  `codeRunner.ts` sandbox shape but generalize it beyond JavaScript and make sure
  env is stripped (currently it passes only PATH, good; keep it that way).

### 3f. Endpoints
```
POST /api/interviews                 create + plan rounds + round-1 greeting
GET  /api/interviews/:id             interview + rounds + messages + workspace
POST /api/interviews/:id/messages    one candidate turn -> orchestrator
PUT  /api/interviews/:id/workspace   debounced editor/canvas sync
POST /api/interviews/:id/run         candidate Run button (no LLM)
POST /api/interviews/:id/checkpoint  silent check-in (stuck detection) [can be later]
POST /api/interviews/:id/end         end now, force reports, final report
GET  /api/interviews/:id/report      final + per-round reports
```

### 3g. Hard rules
- NO mock replies, NO demo fallbacks. If OPENAI_API_KEY is missing, return a clear
  500 with a helpful message. Never fabricate interviewer text or scores.
- Server owns the clock. The model never decides timing.
- A round that ends without a valid report gets ONE retry asking for the report
  only, before any fallback.

---

## 4. Frontend — what to build (this pass)

Use **shadcn/ui + Tailwind only**. Delete `workspace.css` custom classes and the
hand-rolled class names. Keep it clean and minimal, not over-styled.

### 4a. Setup: initialize shadcn
- Run shadcn init, add: button, input, textarea, label, card, tabs, scroll-area,
  badge, sonner (toast). Add the `cn()` util. Wire Tailwind properly.

### 4b. `/` — setup page
- A simple centered card with fields: **Your name, Target role, Company, Resume
  (textarea), Job description (textarea)**. All shadcn components. Minimal styling.
- On submit: `POST /api/interviews`, then `router.push('/interview/{id}')`.
- Remove the marketing copy, the "demo mode", the sample-data defaults dump. A
  small sample-fill button is fine, but no fake interview logic.

### 4c. `/interview/[id]` — the interview room
Exact layout:
- Full height `h-screen` (100vh), no page scroll.
- **Small top navbar** showing: interview title (role @ company), the CURRENT
  round name + a live countdown of time remaining in this round, and what the
  NEXT round is. Keep it one thin bar.
- **Body split:**
  - **Left: chat panel, max width ~30%** (e.g. `w-[30%] max-w-[30%] min-w-[320px]`,
    a chat scroll-area + message input pinned to the bottom, like LeetCode).
  - **Right: workspace, fills the rest.** A shadcn `Tabs` to switch between
    **Code editor** (Monaco) and **Canvas** (Excalidraw). Below the editor: a Run
    button + output panel, and the interviewer's current task if any.
- Load state from `GET /api/interviews/:id` on mount (resume on refresh).
- Send a message: `POST .../messages`, append the interviewer reply, apply any
  editor task / run result returned.
- Debounce workspace sync to `PUT .../workspace`.
- The countdown is driven by the active round's startedAt + plannedMinutes from
  the API; when the server advances the round, the navbar updates.

### 4d. Remove
- `demoReply`, `fallbackReport`, `mode: "demo"`, all canned strings.
- The single-page `stage` switching. Use real routes.
- The custom CSS design system.

---

## 5. Definition of done for this pass

1. `docker compose up` (Postgres) + `prisma migrate` + `bun dev` runs cleanly, and
   the README says exactly how.
2. From `/`, I enter name/role/company/resume/JD, land on `/interview/{id}`, and
   the FIRST interviewer greets me by name and role (real GPT-5.6, not canned).
3. The interview has three real rounds; when a round's time is up (or the agent
   ends it), the orchestrator advances and the next interviewer introduces itself.
   The navbar countdown and next-round label reflect this.
4. In the coding round: a task loads into Monaco, my Run button executes real code
   and shows output, and the interviewer can run my code and comment on real
   results.
5. No mock/demo code paths remain anywhere. Missing API key = clear error.
6. Refreshing `/interview/{id}` resumes exactly where I was.

Build in small, testable steps. After each step, tell me what to test. Do not try
to do all of §3 and §4 in one shot.

---

## 6. Standing rules (keep following these)

- Create files under the correct app (`apps/api/...`, `apps/frontend/...`). Do NOT
  create source files in the repo root.
- No em dashes in any text (comments, UI copy, docs). Use commas or parentheses.
- No mock/demo fallbacks. Real model calls or a clear error.
- Server owns the clock; sub-agents are isolated (own memory + own skill).
- Keep it smooth and minimal: shadcn components, no bespoke CSS design system.
