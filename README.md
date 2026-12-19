# Solzen: Tuition Centre Management & AI Learning Portal

A multi-tenant learning portal for tuition centres. There is no public sign-up: the platform admin onboards institutions, and institutions provision their teachers and students. Teachers generate multiple-choice quizzes from PDFs or topics with OpenAI. A MongoDB-backed cache reuses previously generated question sets, so identical requests cost nothing. Students take quizzes that are graded entirely on the server.

```
feature/
  shared/   Zod schemas and types shared by client and server
  server/   Express + Mongoose API (TypeScript)
  client/   React + Vite + Tailwind SPA (TypeScript)
  docs/     Atlas, Google OAuth, OpenAI and deployment guides
```

## Features by role

| Role | What they can do |
|---|---|
| **Admin** | Create, suspend and activate institutions and their administrators. Search all users, suspend them, issue reset links and view audit history. See AI usage, cache hit rate and estimated spend. Invalidate cached question sets. Set quotas, model prices and cache version. Browse audit logs. |
| **Institution** | Manage students (individually or by CSV import with validated preview), teachers, classes, subjects and enrollments. View the overview dashboard, students needing attention, and assessment and student reports with CSV export. |
| **Teacher** | Upload PDFs (text extracted per page on the server). Generate quizzes from a PDF, a single topic or several topics (even or weighted). Review, edit, reorder and regenerate individual questions. Publish (immutable versions) and assign to a whole class or selected students. Track assignments; view analytics per student, question and topic. Choose the class's Problem of the Day and view class engagement. Class topic mastery, common misconceptions and AI class suggestions. |
| **Student** | Dashboard, assigned quizzes, one-question or list mode with autosave, timer, immediate or after-submission feedback, results with topic strengths and revision suggestions, attempt comparison, and progress charts. Topic mastery, adaptive weak-topic practice, revision from mistakes, spaced-repetition reviews, flashcards, a weekly study plan and "what to work on next" suggestions. SOLZEN XP: level, streak, badges, weekly missions and a daily Problem of the Day. |

## Quick start (local)

Requirements: Node 20.11+ (tested on Node 22).

```bash
cd feature
npm install

# Server config
cp server/.env.example server/.env
#   Set JWT_ACCESS_SECRET and REFRESH_TOKEN_PEPPER to long random strings:
#   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
#   AI_PROVIDER=mock gives you placeholder questions without an OpenAI key.

# Option A: throwaway in-memory MongoDB (replica set), auto-seeded with demo data
npm run dev:memory -w server

# Option B: your Atlas cluster (set MONGODB_URI in server/.env), then
npm run seed            # demo data, refused when NODE_ENV=production
npm run dev:server

# In a second terminal
npm run dev:client      # http://localhost:5173 (proxies /api to :4000)
```

Demo accounts (development seed only):

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `DemoAdmin2026` |
| Institution | `greenfield.admin` | `DemoInst2026` |
| Teacher | `priya.sharma` | `DemoTeach2026` |
| Student | `arjun.mehta` | `DemoStud2026` |

A second institution (`riverside`) is seeded so you can check tenant isolation.

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | Production build of the client (`client/dist`) and server (`server/dist`) |
| `npm run typecheck` | TypeScript checks for all workspaces |
| `npm test` | Server test suite (Vitest + Supertest + in-memory MongoDB replica set) |
| `npm run seed` | Seeds demo data into `MONGODB_URI` (development only) |

The first test run downloads a MongoDB binary (~600 MB) once.

## Architecture notes

### Authentication
- Passwords are hashed with Argon2id. Logins are rate-limited per IP and per username, and an account locks for 15 minutes after 5 failures.
- A 15-minute access JWT and a rotating refresh token, both in HTTP-only cookies. Refresh tokens are stored hashed; replaying a rotated token revokes the whole session family.
- CSRF uses a double-submit token (`tp_csrf` cookie echoed in an `X-CSRF-Token` header) on every state-changing request.
- Each request reloads the user, so suspensions take effect immediately. Accounts on a temporary password can only change it until they do.
- The role selector on the login page is UX only. A mismatch is rejected like a wrong password, and authorisation always uses the role stored in the database.
- Google sign-in verifies the ID token on the server and only links to an existing account (by Google `sub`, or verified email). It never creates accounts.

### Tenant isolation
- `institutionId` comes from the authenticated user record, never from the request.
- Every institution, teacher and student query is filtered by it. Teachers are further limited to the classes they are assigned to.
- Cross-tenant ids return 404.
- Request bodies are stripped of `$` and `.` keys and validated with Zod.

### AI quiz generation and cost control
1. Requests are normalised: case, whitespace, sorted topics for even distribution, weights kept for weighted.
2. PDF text is hashed after extraction; the filename is never used.
3. The **cache key** is a SHA-256 of every input that changes the output: subject, topics or source hash, count, difficulty, type, option count, language, instructions, prompt version, model, temperature and cache version.
4. `QuizGenerationCache` has a unique index on `{scope, institutionId, cacheKey}` and doubles as the **generation lock**:
   - The first request inserts a `generating` row with a 90-second lock, refreshed by a heartbeat while generation runs.
   - Concurrent identical requests wait for that row.
   - Failed or abandoned locks are taken over atomically.
   - Result: one model call per unique request (covered by a test).
5. Topic-only requests without instructions use a **global** cache shared across institutions. Anything with uploaded material or teacher instructions is **institution-scoped**.
6. Model output uses OpenAI structured outputs (Responses API + Zod), then semantic validation:
   - exactly one correct option that exists;
   - distinct options;
   - an explanation of at least 20 characters;
   - no duplicates by normalised hash.

   One top-up call replaces rejected questions.
7. Questions go into a bank that is deduplicated by a unique `{scope, institutionId, questionHash}` index.
8. Quotas only gate real model calls; cache hits are always free:
   - per-teacher hourly limit;
   - per-institution daily limit.
9. Every request is logged to `AIUsageLog`: model, tokens, estimated cost, hit/miss, status and correlation id. Prompts and student data are never logged.

### Quizzes, grading and history
- Publishing creates an immutable `QuizVersion`. Assignments and attempts reference that version, so later edits never change past results.
- Grading uses the stored answer key, with optional negative marking (floored at 0). It makes no AI calls and ignores any client-sent score.
- Attempt limits, opening and closing times, time limits (30-second grace, then auto-submit) and "one open attempt" are all enforced by the server and by unique indexes.
- Answers and explanations are never returned before the quiz policy allows it. In immediate-feedback mode, a checked answer is locked.

### Gamification (SOLZEN XP)
XP measures **effort and consistency, not ability**. It lives in its own collections (`StudentStats`, `XpEvent`, `GamificationActivity`, `StudentBadge`, `StudentMission`, `DailyProblem`, `DailyProblemResponse`) and its own service (`server/src/services/gamification/`). Nothing in grading, progress, topic strengths or any teacher/institution report reads it. Every tunable number is in `server/src/config/gamification.ts`.

- **One entry point.** `onAttemptGraded(attempt)` runs from every grading path (manual submit, timer auto-submit, expiry on load). `onDailyProblemAnswered(response)` runs after a Problem-of-the-Day answer. Both never throw, so a failure can't break grading. Recent graded work without a reward marker is picked up again when the student opens their dashboard.
- **Idempotent and server-authoritative.** Each source is processed in one replica-set transaction that first bumps the student's `StudentStats` row, so concurrent awards for the same student conflict and retry. A `GamificationActivity` marker (unique per source) stores the rewards, so retries and double submits return the same result. `XpEvent` is unique on `{studentId, sourceType, sourceId, reason}` and `StudentBadge` on `{studentId, badgeKey}`. `StudentStats.xpTotal` always equals the ledger sum (tested). Client-sent scores or rewards are ignored.
- **XP per graded attempt:**
  - 10 per correct answer × difficulty multiplier (easy 1, medium 1.5, hard 2);
  - +20 for completion (at least one answer);
  - +30 for a perfect score.

  Only the first graded attempt of a quiz version per day earns XP. Quiz and Problem-of-the-Day XP is capped at 500 per day. Mission rewards are exempt from the cap.
- **Problem of the Day:** 25 XP if correct, 5 if attempted.
- **Levels:** everyone starts at level 1. Level n+1 starts at `round(100 · n^1.5)` cumulative XP (100, 283, 520, 800, 1,118, …). The API returns `xpIntoLevel` and `xpForNextLevel` for the "1,240 / 1,800" bar.
- **Days** are calendar days in the institution's time zone (`Institution.timezone`, default `Asia/Kolkata`). A day counts once the student has at least one graded attempt or Problem-of-the-Day answer.
- **Streaks:**
  - Gap of 1 day: +1.
  - Gap of 2 days: a streak freeze covers the missed day and the streak continues. A student holds at most 1 freeze, refilled every ISO week.
  - Any longer gap resets the streak to 1.
  - The weekly streak counts consecutive ISO weeks with at least 3 active days.
- **Badges:** 15 code-defined badges, covering first quiz, first perfect score, 3/7/30-day streaks, 10/50 quizzes, 5 quizzes in one topic, level 5/10, a solved Problem of the Day, Problem of the Day 7 days in a row, comeback after 7+ days away, first mission and a 3-week habit. The badges page shows progress toward the locked ones.
- **Missions:** 3 per student per ISO week, chosen deterministically (seeded by student id + week) from 8 templates. One template targets a weak topic taken from the existing topic strengths. Repeat attempts that earn no XP don't count, so missions can't be farmed. A completed mission awards XP once.
- **Problem of the Day:**
  - Each student sees **one** problem a day. A student in several classes gets them in rotation: class index = days since epoch mod number of classes (classes ordered by id). Only that day's class problem can be answered.
  - Picked lazily on the first request each day per class. The unique `{classId, day}` index makes concurrent first requests converge.
  - The pick is deterministic: a hash of class + day selects from the institution's published, non-archived questions for the class's subjects, excluding questions the class saw in the last 30 days.
  - The question is snapshotted, so its answer key can't change later.
  - Students get one attempt, graded on the server. The answer and explanation are revealed only after they answer.
  - Teachers of the class can choose the question for today or a future day, until a student has answered. Overrides are audit-logged.
- **Teacher engagement view:** active days in the last 7 and 30 days, current/best streak, weekly habit, XP this week and level. It is labelled "engagement", never "performance", and shows no usernames or emails.
- **Notifications:** new badges and level-ups appear in the bell menu with an icon and link to *Achievements*.
- **Institution switch:** *Settings → Gamification* turns gamification off (nothing is awarded, and the student and teacher UI hides it) and sets the time zone. Attempts graded while it was off are never back-filled. Changes are audit-logged.

| Endpoint | Role | Purpose |
|---|---|---|
| `GET /api/student/gamification` | student | level, streak, personal bests, today's Problem of the Day, missions, latest badges |
| `GET /api/student/badges` | student | earned and locked badges with progress |
| `GET /api/student/xp-history?page=` | student | paginated XP ledger |
| `GET`/`POST /api/student/daily-problem` | student | today's problem (one per student) / answer it once |
| `POST /api/student/attempts/:id/submit` | student | response now includes `rewards` (`xpGained`, `levelUp?`, `newBadges`, `missionsCompleted`, `streak`) |
| `GET`/`PUT /api/teacher/classes/:classId/daily-problem?date=` | teacher | view the pick and candidates / choose the question |
| `GET /api/teacher/classes/:classId/engagement` | teacher | class engagement |
| `PATCH /api/institution/settings/gamification` | institution | `gamificationEnabled`, `timezone` |

**Try it** (`npm run dev:memory -w server`, then `npm run dev:client`). The seed replays the demo history through the award hooks.
- **Student** `arjun.mehta`: the dashboard shows Level 4 (120 / 280 XP), a 6-day streak at risk, and today's unanswered Problem of the Day. Answer it to see the toasts and keep the streak. *Achievements* shows badges, missions and XP history. Submit a quiz under *My quizzes* to see XP, badge and level-up toasts.
- **Teacher** `priya.sharma`: *Engagement*, then class *Grade 9 – A*. See today's pick, choose another question (or pick a future date), and view the engagement table.
- **Tenant isolation:** Riverside has its own seeded XP, streaks and badges. Sign in as `rs.liam.carter` / `DemoStud2026` (or teacher `rs.daniel.okafor` / `DemoTeach2026`) and none of Greenfield's data appears.
- **Institution** `greenfield.admin`: *Settings → Gamification (SOLZEN XP)*. Turn it off and the student's dashboard card and *Achievements* item disappear.

### Mastery and adaptive learning (Phase B)
**Academic mastery is the only score teacher, parent and institution reports use.** It comes only from graded teacher-assigned quizzes. Practice, revision, reviews, flashcards and XP never change it, and it never changes XP. Code: `server/src/services/learning/`. All numbers: `server/src/config/learning.ts`.

- **Mastery** (`ConceptMastery`, per student × subject × topic):
  - The value is an exponentially weighted accuracy over answered questions in time order: `m1 = x1`, `mn = mn-1 + an(xn - mn-1)` with `an = max(0.25, 1/n)`. The first four answers are a plain average; after that, each answer moves mastery 25% of the way. Unanswered questions count as wrong.
  - Confidence is `1 - e^(-answered/6)`.
  - Levels: *not enough data* (fewer than 3 answers), *needs work* (< 60%), *developing*, or *mastered* (≥ 80% with confidence ≥ 0.5).
  - Rows are fully recomputed after every graded attempt (submit, timer auto-submit or expiry), so updates are idempotent and self-healing. Rows are also rebuilt when stale.
  - It is the single source of **weak topics**: the student, teacher and institution progress views, the Phase A weak-topic mission, adaptive practice, flashcards, the planner and recommendations. The result page's per-attempt "revise" list is still feedback on that attempt only.
- **Misconception hints:**
  - Generation asks the model for a short `misconceptionTag` per wrong option (prompt version `mcq-v2`, so cache keys change).
  - Tags are normalised, dropped from the correct option, stored in the bank and quiz versions, and editable in the quiz editor. They are never sent to students.
  - *Teacher → Mastery* shows the most frequently chosen misconceptions per class and topic.
- **Open quizzes never leak:** questions from any quiz version assigned to the student's class that is upcoming or still open are excluded from practice, revision, reviews, flashcards and the Problem of the Day (this also tightens Phase A). Reviews are not created from quizzes that hide correct answers.
- **Adaptive practice** ("Practise my weak topics"):
  - Questions come from the institution's published, non-archived bank for the student's class subjects; the bank is always filtered by `institutionId`.
  - A topic is chosen with weight `(1 - mastery) + 0.15`. Difficulty starts from mastery and moves one step up after a correct answer and one step down after a wrong one.
  - Grading is on the server. There is one open session per kind, and double answers are rejected.
  - It earns effort XP (half the quiz rate, within the daily cap; it counts toward streaks and day-based missions). It never changes assignment results or mastery.
- **Revision from mistakes:**
  1. Wrong answers from graded attempts and practice in the last N days come first.
  2. If there are fewer than 5, it tops up from the bank in the same topics.
  3. Only if still short, it generates similar questions through the **same cached AI pipeline** (cache key, lock, quotas, `AIUsageLog` with feature `revision_generation`). Only subject and topic names are sent. When the quota is exhausted or AI is off, the session starts with what exists, plus a notice.
- **Spaced repetition:** SM-2 per student × question (`ReviewItem`).
  - Every missed question is due the next day. Intervals then go 1 → 6 → `round(interval × EF)`, with `EF' = max(1.3, EF + 0.1 - (5-q)(0.08 + (5-q)·0.02))`. Quality is 4 for correct and 1 for wrong.
  - Reviews are graded on the server. Optimistic concurrency rejects a double answer.
  - The dashboard shows "Due today".
- **Flashcards:** the front is the question stem; the back is the correct answer plus the explanation. Order: due reviews, then weak topics, then the rest. *Don't know* schedules (or lapses) the card in the same SM-2 queue. *Know* advances a due card, and otherwise does nothing, so known cards don't flood the queue.
- **Study planner** (rule-based, 7 days):
  - assignments go on the day before they are due;
  - reviews go on their due day;
  - one revision slot if there are recent mistakes;
  - weak-topic practice goes on the lightest days.

  At most 4 items a day.
- **AI recommendations:** a short "what to work on next" for students, and per class for teachers.
  - Prompts contain only aggregated numbers (topic names, mastery %, confidence, counts, misconception tags). Never names, usernames, emails or ids (tested).
  - Cached per target per day.
  - Limited by a per-institution daily cap.
  - Logged without content.
  - A rule-based fallback is used when AI is off, fails or is over the cap. `AI_PROVIDER=mock` works.

| Endpoint | Role | Purpose |
|---|---|---|
| `GET /api/student/mastery` | student | topic mastery and weak topics |
| `GET /api/student/reviews/due`, `POST /api/student/reviews/:id/answer` | student | spaced-repetition queue |
| `GET /api/student/flashcards`, `POST /api/student/flashcards/:id/grade` | student | flashcards (Know / Don't know) |
| `GET`/`POST /api/student/practice`, `POST /api/student/revision`, `GET /api/student/practice/:id`, `POST /api/student/practice/:id/answer` | student | adaptive practice and revision sessions |
| `GET /api/student/study-plan`, `GET /api/student/recommendations` | student | weekly plan, what to work on next |
| `GET /api/teacher/classes/:classId/mastery`, `GET /api/teacher/analytics/misconceptions?classId=`, `GET /api/teacher/classes/:classId/recommendations` | teacher | class mastery, misconceptions, class suggestion |
| `GET /api/institution/reports/mastery` (and `mastery.csv`) | institution | institution-wide topic mastery |

**Try it:**
- **Student** `arjun.mehta`: the dashboard shows *Due today* (seeded reviews) and *What to work on next*. Open *Practice* to review, use flashcards, see the week's plan and topic mastery (Percentages and Ratios are weak). Start *Practise my weak topics* or *Revise my mistakes*. *Progress* shows the same mastery.
- **Teacher** `priya.sharma`: *Mastery*, then *Grade 9 – A*. See the class suggestion, topic mastery, common misconceptions (e.g. "ignores decimal places") and students' weak topics. The quiz editor has a misconception field on each wrong option.
- **Institution** `greenfield.admin`: *Reports → Topic mastery* (with CSV export). Riverside (`rs.liam.carter`) sees only its own data.

## Roadmap

The upgrade to the approved *Quiz Portal Requirements v1.0* is tracked in [docs/v1-roadmap.md](docs/v1-roadmap.md) (phases, migration strategy, phase log) and [docs/v1-requirements-checklist.md](docs/v1-requirements-checklist.md) (status of every requirement). Phase 1 (confidence, four feedback cases, class-band and Tamil feedback, Read in Tamil, Check yourself) is complete.

Earlier roadmap:

| Phase | Feature | Status |
|---|---|---|
| Core | AI quizzes from PDFs/topics, question bank, editor, publish/assign, grading, timers, feedback, analytics, reports, CSV onboarding, OCR | Live |
| A · Gamification | SOLZEN XP, levels, streaks with freezes, 15 badges, weekly missions, Problem of the Day, teacher engagement view | Live |
| B · Mastery & adaptive | Concept mastery, misconception hints, adaptive practice, revision from mistakes, spaced repetition, flashcards, study planner, AI recommendations | Live |
| C · Competitive | Contests, SOLZEN Rating, leaderboards, friend challenges, live battles, seasons | Planned |
| D · Teacher & institution | Exam builder, secure exam mode, live classroom quizzes, collaboration, gap reports, parent reports, subscriptions | Planned |
| E · Toolkit | Revision room, exam simulation, multilingual UI, offline PWA, accessibility pass, portfolio & certificates, image questions, AI doubt assistant | Planned |

## Configuration guides

- [MongoDB Atlas](docs/atlas.md)
- [Google sign-in](docs/google-oauth.md)
- [OpenAI, PDF and OCR](docs/openai.md)
- [Deployment: Vercel + Render + Atlas](docs/deploy.md)

## What needs external configuration

These integrations are implemented but only work once you provide credentials:

| Integration | Variables | Without it |
|---|---|---|
| MongoDB Atlas | `MONGODB_URI` | use `npm run dev:memory` locally |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL` | generation returns "not configured"; cached sets still work; `AI_PROVIDER=mock` for local demos |
| Google sign-in | `GOOGLE_CLIENT_ID` | the Google button is hidden |
| File storage | `STORAGE_DRIVER=mongodb` (GridFS in the app database) or `s3` with `S3_*` | local disk storage (development only, refused in production) |
| Email | `SMTP_URL`, `MAIL_FROM` | invitation and reset links are shown to the admin to share manually and logged in development |
| OCR for scanned PDFs | none: built in (`tesseract.js`, English data bundled); `OCR_ENABLED=false` turns it off. See docs/openai.md | with OCR off, scanned PDFs are flagged "needs OCR" |
