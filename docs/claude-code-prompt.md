# Claude Code prompt: add the SOLZEN pitch-deck features to the tuition portal

You are working in the `feature/` monorepo (npm workspaces: `shared/` Zod schemas, `server/` Express + Mongoose + TypeScript, `client/` React + Vite + Tailwind). Read `README.md` and the files under `docs/` first. They describe the architecture and the rules this codebase already follows.

Your goal: extend this portal into the product described in the SOLZEN pitch deck ("Beyond Quizzes. Towards Understanding." Understand → Assess → Reinforce → Apply). Build it phase by phase, as listed below. **Stop after each phase**, show me a summary and wait for my go-ahead before starting the next.

---

## 0. Before you write any feature code

1. Explore the codebase and tell me in under 15 lines how these work now: auth/roles, tenant isolation, quiz → QuizVersion → QuizAssignment → QuizAttempt/StudentAnswer, grading, `services/progress.ts` and `services/analytics.ts`, AI generation and cache, notifications, audit logs, and the test helpers.
2. Housekeeping:
   - `server/src/server.js` is a stale duplicate of `server.ts`. Nothing runs it, and it is missing `resumeMaterialProcessing()`. It also sets `dns.setServers(["8.8.8.8","8.8.4.4"])`, which I added to work around Atlas SRV lookups failing. Move that DNS override into `server.ts` behind an env flag (`DNS_SERVERS`, comma-separated, unset by default), then delete `server.js`.
   - `server/.env.txt` duplicates `server/.env`. **Do not open, print or copy either file's values.** Just tell me to delete `.env.txt` myself.
   - The README says OCR is "not wired", but `tesseract.js`, `services/materials.ts` and `test/materials-ocr.test.ts` exist. Correct the README.
3. Run `npm run typecheck` and `npm test` to get a baseline. Report anything that already fails before you change code.

## 1. Non-negotiable rules (apply to every phase)

- **Tenant isolation:** `institutionId` always comes from the authenticated user, never from the request. Every new query filters by it. Cross-tenant ids return 404. Teachers only see their assigned classes. Add a tenancy test for every new endpoint group (follow `test/tenancy.test.ts`).
- **The server is authoritative:** XP, ratings, streaks, badges, mastery, contest scores and certificates are computed only on the server, from stored answers and answer keys. Ignore any score or reward the client sends. Make awards idempotent: use a unique index on (`userId`, `sourceType`, `sourceId`, `reason`) so a retry or double-submit can never award twice.
- **Three separate scores (deck slide 12):** keep them in separate collections and code paths. None may feed into another.
  - **SOLZEN XP:** effort and consistency (practice, streaks, missions). Used for levels, badges and rewards. Never shown as ability or a grade.
  - **SOLZEN Rating:** relative performance in timed contests. Can rise or fall. Used for rankings, rank promotions and contest matching. Never shown as an academic judgement.
  - **Academic mastery:** concept/topic mastery from diagnostic quizzes and teacher exams. This is the only score teacher, parent and institution reports use. XP and rating never inflate it.
- **Users are school students (minors):**
  - Leaderboards show a display name or initials only, never usernames or emails.
  - Leaderboards are class/school-scoped by default. A global leaderboard is opt-in per institution, and its entries are anonymised to "First name + initial · Institution".
  - No public profiles.
  - No free-text chat between students. Friend challenges are only between students in the same institution.
- **AI:**
  - Reuse the existing generation pipeline in `services/ai/`: cache key, generation lock, quotas, `AIUsageLog`, structured outputs plus semantic validation. Extend the cache key for any new input that changes the output.
  - Never log prompts, student answers or student names. Never send student names or ids to OpenAI.
  - Every AI feature must work with `AI_PROVIDER=mock`.
- **Conventions:**
  - Request/response schemas go in `shared/src/schemas/` (Zod), then are imported on both sides.
  - Validate every body.
  - Audit-log admin, institution and teacher actions.
  - Follow the existing folder layout: `server/src/modules/<role>/`, `server/src/services/`, `client/src/features/<role>/`, and the UI primitives in `client/src/components/ui`.
- **Published `QuizVersion`s stay immutable.** New exam/contest features must reference versions; they must never mutate them.
- **Definition of done for every phase:**
  - `npm run typecheck` passes.
  - `npm test` passes, with new tests for the main flows, the permission and tenancy rules, and award idempotency.
  - `npm run build` succeeds.
  - `npm run seed` / `dev:memory` seed realistic demo data for the new features, so I can click through them with the demo accounts.
  - README updated.
- Keep each phase shippable. Prefer extending existing models and services over parallel ones. Ask me before adding heavy dependencies. Small, well-known ones are fine.

## 2. What already exists (do not rebuild)

These deck features are already implemented; reuse and extend them:
- AI quizzes from PDFs and topics, with explanations
- Question bank
- Quiz editor
- Publish and assign to a class or to selected students
- Automated grading with negative marking
- Timers and attempt limits
- Immediate or after-submission feedback
- Topic strengths and revision suggestions
- Attempt comparison and progress charts
- Teacher analytics per student, question and topic
- "Students needing attention"
- Institution dashboard and reports with CSV export
- Multi-class, teacher and student management
- CSV bulk onboarding
- Role-based access
- Google sign-in
- Notifications
- Audit logs

## 3. Phases (deck roadmap phases 4–6, plus the toolkit)

### Phase A: Gamification core (deck pillar 01)
- **Models:**
  - `XpEvent`: ledger, idempotent.
  - `StudentStats`: XP total, level, current/best daily streak, weekly streak, personal bests, last-active date in the institution's timezone (add an `Institution.timezone` field, default `Asia/Kolkata`).
  - `Badge` definitions: seeded and code-defined.
  - `StudentBadge`.
- **XP rules:** award on graded attempts. Scale by difficulty (easy/medium/hard multipliers) and by correct answers. Cap the XP per quiz per day, so repeating a quiz cannot farm XP. Levels follow a documented curve (for example 100·n^1.5) and live in one config file.
- **Streaks:** a day counts when a student completes at least one graded practice item. One "streak freeze" per week.
- **Badges:** at least 12 initial badges, e.g. first quiz, 7/30-day streak, 100% score, 5 quizzes in a topic, comeback after a break.
- **Problem of the Day:** one question per class per day, picked from the institution's published question bank for that class's subjects, with no repeats for 30 days. One attempt per student. Teachers can override the pick.
- **Missions:** weekly missions generated from templates, e.g. "Finish 3 quizzes in Algebra" or "Keep a 5-day streak". They track progress and award XP.
- **Student UI:** the dashboard card from deck slide 6 (level, XP bar "1,240 / 1,800", streak, Problem of the Day), a badges page, missions, and level-up / badge toasts using `sonner`.
- **Tests:** XP idempotency, the daily cap, streak calculation across day boundaries and timezones, badge unlock rules.

### Phase B: Mastery and adaptive learning (deck pillar 02, roadmap phase 5)
- **Mastery:** a `ConceptMastery` record per student × subject × topic, updated after every graded attempt. Use a documented algorithm, e.g. an exponentially weighted accuracy with a confidence measure based on attempt count, and record the last practised date. This becomes the source for "weak topics" in the student, teacher and institution views; replace any ad-hoc calculations with it.
- **Misconception hints:** when generating questions, ask the model for a short `misconceptionTag` per wrong option (shared schema + validation; part of the cache key via a prompt version bump). Teacher analytics show the most frequently chosen misconceptions per class and topic.
- **Adaptive practice:** a "Practice my weak topics" flow, available to students outside assignments. It picks questions from the institution's published bank weighted by low mastery, and adjusts difficulty up or down after each answer. It awards XP but does not change assignment results.
- **Revision from mistakes:** auto-build a revision quiz from a student's wrong answers in the last N days, using existing questions first. Generate new similar questions through the cached AI pipeline only if the bank lacks enough, and respect the quotas.
- **Spaced repetition:** an SM-2 style schedule per student × question for items answered wrong. "Due today" review queue on the dashboard.
- **Flashcards:** auto-generated from questions and explanations in the bank. Students mark Know / Don't know, which feeds the same spaced-repetition schedule.
- **Study planner:** a weekly plan built from upcoming assignment deadlines, due reviews and weak topics. Rule-based first; no AI needed.
- **AI recommendations:** a short, plain-language "what to work on next" for students and per-class for teachers. Generated from aggregated mastery numbers only (no names), cached per student per day, and with a fallback when AI is not configured.
- **Tests:** mastery updates, SM-2 scheduling, adaptive selection that never leaks another tenant's questions, and recommendation prompts that contain no PII.

### Phase C: Competitive learning (deck pillar 03, slides 11–12)
- **Contests:**
  - A `Contest` is created by an institution or teacher (class/school scope) or the platform admin (global, opt-in institutions). It has a start/end window, a fixed duration, and a frozen set of `QuizVersion` questions.
  - Weekly contests can be scheduled. Daily challenges reuse Problem of the Day.
  - Scoring: correct answers, then time as the tie-break. Server-side timing only; late submissions are rejected.
  - Answers and the leaderboard stay hidden until the contest ends; results are published at the end.
- **SOLZEN Rating:**
  - Elo/Glicko-style update after each rated contest, based on placement within the contest.
  - New players start at 1200, with a provisional period for the first 5 contests.
  - Store `RatingHistory` and contest history per student.
  - Rank tiers with promotion and demotion (e.g. Bronze, Silver, Gold, Platinum, Diamond), with thresholds in one config file.
- **Leaderboards:**
  - XP: class, school and (opt-in) global; weekly and all-time.
  - Rating: school, and seasonal with an admin-configurable 3-month season, reset to a soft rating at season start.
  - Use efficient aggregation with indexes or a periodically refreshed snapshot collection. No N+1 queries.
- **Friend challenges:** a student challenges a classmate to the same 5-question set; both results show side by side.
- **Real-time quiz battles:**
  - Socket.IO on the existing Express server, authenticated with the same access-token cookie and the CSRF rules adapted for the handshake.
  - Same-institution matchmaking by rating, 2–4 players, synchronized questions, server-side timing and scoring.
  - Reconnect handling.
  - Battles award XP and rating only if I enable "rated battles". Default: XP only.
  - Make sure it works behind Render; document any config in `docs/deploy.md`.
- **Seasonal championships and tournaments:** contests grouped into a season or tournament, with a final standings page.
- **Tests:** rating math with known fixtures, late-submission rejection, the results-hidden-until-end rule, leaderboard tenancy and anonymisation, and an integration test for the battle socket flow.

### Phase D: Teacher and institution extensions (deck pillars 04–05)
- **Custom examination builder and examination management:**
  - An `Exam` groups sections, each drawn from a `QuizVersion` or the question bank, with marks, negative marking and a schedule.
  - Institution-level exam calendar.
  - Results feed academic mastery and reports, but never XP or rating, beyond optional participation XP.
- **Secure examination controls:** question/option shuffling per student, one-question-at-a-time mode, no going back (optional), a fullscreen request with blur/tab-switch event logging (logged for the teacher, not auto-penalised), an IP/session lock for the attempt, and server-enforced windows. Be honest in the UI that browser controls are deterrents, not guarantees.
- **Live classroom quizzes:** the teacher starts a live session; students join with a code. The teacher advances the questions and sees a live response distribution. Reuse the Phase C socket layer.
- **Teacher collaboration:** share quizzes and question sets with other teachers in the same institution (copy-on-share, so the original owner's versions stay immutable), and add comments on questions.
- **Learning gap reports:** a class × topic mastery heatmap and a per-student gap report, exportable as CSV and PDF. Use `pdfkit` or similar; ask me first.
- **Parent progress reports:**
  - The institution adds parent contacts per student.
  - A periodic report (academic mastery, attendance on assignments, streaks) goes out by email through the existing mailer. When SMTP isn't configured, the existing fallback applies: shareable links shown to the admin.
  - Parents get a read-only, expiring, signed link, not an account, unless I ask for parent accounts later.
- **Subscription management (platform admin):** plans with limits (students, teachers, AI generations/month, features such as contests and battles), assigned per institution. Enforce the limits server-side, and show usage against limits. No payment gateway yet; just leave a clean extension point.
- **Tests:** exam scheduling and windows, shuffling stability per attempt, live-session permissions, share-copy immutability, report tenancy, plan-limit enforcement.

### Phase E: Advanced learning toolkit (deck slide 15)
- **Smart revision room:** one page that combines the due spaced-repetition reviews, flashcards, revision-from-mistakes and weak-topic practice.
- **Exam simulation:** a timed full-length mock built from a blueprint (subjects, topic weights, difficulty mix), using the exam engine.
- **Multilingual learning:**
  - i18n the client with `react-i18next`: English, Tamil and Hindi to start, with the language switcher in the profile.
  - The existing `language` generation field already lets teachers generate quizzes in Tamil/Hindi; make sure Indic text renders correctly in the UI and in PDF/CSV exports (UTF-8 BOM for CSV).
- **Offline practice:** make the client a PWA (vite-plugin-pwa). Students can download a practice set (questions without answer keys) to IndexedDB (`idb-keyval` is already a dependency), answer it offline, and sync on reconnect. The server grades on sync. Offline sessions earn practice XP only, never contest or exam credit.
- **Accessibility:** WCAG 2.1 AA pass on the student flows. That means keyboard navigation, focus states, ARIA labels on quiz controls, contrast, `prefers-reduced-motion` for animations, and a text-size setting. Add `@testing-library` a11y checks where practical.
- **Learning portfolio and digital certificates:**
  - A student-only portfolio page: badges, mastery by subject, contest history, certificates.
  - Certificates: PDF, issued by the server for subject mastery milestones, contest placements and course completion. Each has a unique verification id and a public verify page that shows only the student's name, the certificate title, the institution and the date.
- **Visual/diagram questions:** allow an image per question and per option. Upload through the existing storage service (local or S3), with type and size validation, and render in the quiz UI. AI generation of diagrams is out of scope for now.
- **AI doubt-solving assistant (text):** a student asks about a specific question or explanation. The assistant answers using only that question, its explanation and the class's material excerpts. It applies a safety system prompt suitable for school students, has a per-student daily quota, is logged in `AIUsageLog` without content, and works with mock mode. Voice input via the browser Web Speech API is optional, behind a feature flag.

## 4. How to report back after each phase

- What you built: models, endpoints, pages.
- The decisions you made and the alternatives you considered.
- Anything you deferred.
- The test and typecheck results.
- The demo logins and the exact click path to see each feature.
- Then update the roadmap table in the README (Live / In build / Planned) so it can go straight into the pitch deck's roadmap slide.

Start with step 0.
