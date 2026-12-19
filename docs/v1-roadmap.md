# Solzen Quiz Portal v1.0: implementation roadmap

Source of truth: *Solzen Quiz Portal Developer Requirements v1.0* (15 December 2026). Section numbers below (§) refer to it.
Requirement-by-requirement status: [v1-requirements-checklist.md](v1-requirements-checklist.md).

## Principles

- **Upgrade, don't rebuild.** Every change is additive until a phase explicitly replaces something, and then only behind a tested migration.
- **Existing data stays valid.** New fields are optional with defaults; no backfill is needed to deploy a phase.
- **No fake numbers.** Dashboards show only values computed from stored records; below the minimum sample sizes (§6 fair-use) they show counts or "not enough data".
- **Students never trigger AI.** All AI work happens when a teacher acts (generate, assign) or in background jobs. The only AI text produced on a student's request is the short daily study recommendation, which contains no questions.
- **Each phase ships on its own:** tests, typecheck and build green; documented in the phase log below.

## Phases and dependencies

The ten phases follow the order agreed for this upgrade. Some PDF requirements depend on a later phase; where that matters, the dependency is listed so nothing is claimed early.

| Phase | Scope | Depends on | Main data changes |
|---|---|---|---|
| **1. Student experience** ✅ | Sure / Not sure / Guessed; four feedback cases; class-band explanations; Check yourself; what to revise; Read in Tamil; Tamil-authored feedback | none | `StudentAnswer` + confidence, language, timeMs, feedbackCase, tipType, check; `QuizAssignment.classBand`; new `FeedbackContent` |
| **2. AI generation and caching** | Concept tag, Bloom level, class band, source page per question; 4 options / true-false / numeric; photos, DOCX, pasted text, PDF ≤ 20 MB / 50 pages with page range; Tamil OCR; SHA-256 extraction reuse; separate solver call that blocks publish; bank-first; Redis lock (60 s) + BullMQ worker; explanation reports (3 hide); teacher review of held feedback | 1; concept tags need Phase 3's concept map to be meaningful (a free-text tag is stored until then) | `Question`/`QuizVersion` metadata; `LearningMaterial.fileHash`; `FeedbackContent.reports`; Redis |
| **3. Next-topic readiness** | Concept map with prerequisites and syllabus order; next topic pre-filled; 2 readiness questions not scored; prerequisite mastery; pre-drafted next quiz; T14 card; teacher suggestions approved by super admin | 2 (generation), concept map content from the Solzen academic team | `Concept`, `ConceptSuggestion`; quiz `nextTopicConceptId`; question `isReadiness` |
| **4. Teacher app** | Today / Results / Classes; under-5-minute flow; automatic draft saving; tomorrow's plan; students to talk to; readiness card; reteach tags; T1-T14 | 1, 3, **7** (T1-T14 must be computed from the event log, §7) | `ReteachTag`, `ParameterValue` |
| **5. Management dashboard** | M1-M12; this week's classes/teachers needing support; fair-use rules (20 students, 4 quizzes, 24 h teacher-first, ≥ 20 answers per item, no ranking) | 4, 7, 8 | school targets |
| **6. Super admin** | Schools, users, concept-map approval, question bank review, every threshold and time limit as a setting, AI calls / cache hit / cost per school per month, errors | 2, 3 | settings schema for all §6 thresholds |
| **7. Event log and analytics** | Append-only events (§7 types), `POST /events` idempotent by event_id, device offline queue with original timestamps, nightly pseudonymous Parquet export | none; **recommended before Phase 4** | `Event` (append-only), export job, object storage |
| **8. Automatic re-check** | 3-5 questions 7-10 days later on wrong/guessed concepts + class weak concepts; feeds T5, T6, M4, M9 | 1 (feedback cases already stored), 7 | `Recheck` |
| **9. UI/UX redesign** | §2 design system, PWA, 16 px body, one sans family, 150-200 ms motion, no decorative art; decision on gamification and exam mode | all screens exist | none |
| **10. Security, performance, testing** | DPDP consent and exemption gating; school code + PIN for Class 6-8; retention; load test (500 submits/min, 45 concurrent → 1 AI call); answer-key accuracy test set (450 questions); 5-teacher usability test | all | `Consent` |

**Recommended ordering change:** run Phase 7 (event log) before Phase 4. §7 requires every parameter to be computable from the event log; building T1-T14 on the current collections first would mean rewriting them.

## Target architecture: migration strategy

The PDF's stack (§9) is Next.js, NestJS, PostgreSQL 16 + pgvector with row-level security, Redis + BullMQ, S3-compatible storage, OpenAI behind an AIProvider interface, India-region hosting. The current stack is React/Vite, Express, MongoDB Atlas, Gemini, Vercel + Render.

Not every swap pays for itself. Ranked by how much each one is needed for a PDF requirement:

| Change | Needed for | When | Notes |
|---|---|---|---|
| Redis + BullMQ | §8 per-key lock (45 requests → 1 call), durable AI jobs, re-check scheduler, nightly export | Phase 2 | Additive: Render Key Value or Upstash (India region needs checking); a separate worker process |
| S3-compatible storage | Files, Parquet exports | Phase 2/7 | `STORAGE_DRIVER=s3` already implemented; switch config, migrate GridFS files with a script |
| OpenAI as default provider | §9 | Any time (config) | `AI_PROVIDER=openai`; the `QuizGenerator` interface is the AIProvider; Gemini stays as an alternative |
| India-region hosting | §9, DPDP | Before pilot | Atlas and AWS have Mumbai; Render's regions should be checked (likely no India region) |
| PostgreSQL 16 + pgvector + RLS | §9 RLS on school_id; §8 embedding reuse (≥ 0.95); SQL analytics for 26 parameters | Dedicated migration after Phase 7 | Largest change: see below |
| NestJS | §9 | With or after Postgres | Mostly a structural port; services are framework-independent TypeScript |
| Next.js | §9 | Phase 9 or later | Least benefit for an authenticated PWA; Vite + a PWA plugin meets §11 page-weight targets. Decision for the founder |

### MongoDB → PostgreSQL plan (not started; requires approval)

1. **Schema.** Postgres tables per §9, with `school_id` on every tenant table and RLS policies. Every Mongo `_id` keeps a row in an `id_map(collection, mongo_id, uuid)` table so links and audit references survive.
2. **Mapping.**

| Mongo collection | Postgres table(s) |
|---|---|
| Institution | schools |
| User (+ new consent records) | users, consents |
| Session, AuthToken | sessions, auth_tokens |
| Subject, Class, Enrollment, Class.teacherIds | subjects, class_sections, enrollments, teaching_assignments |
| Question | questions, question_versions, options |
| Quiz, QuizVersion | quizzes, quiz_versions, quiz_items (+ question_versions, options for snapshots) |
| QuizAssignment | assignments |
| QuizAttempt, StudentAnswer | attempts, responses |
| LearningMaterial | source_documents, source_chunks |
| QuizGenerationCache, FeedbackContent | ai_cache (kind = question_set / feedback) |
| GenerationJob | ai_jobs (history; live jobs move to BullMQ) |
| AIUsageLog | ai_usage |
| AuditLog, Notification, PlatformSetting | audit_log, notifications, settings |
| ConceptMastery | concept_mastery (recomputable from events) |
| ReviewItem, PracticeSession, Recommendation | kept as tables or retired: decision with gamification |
| StudentStats, XpEvent, GamificationActivity, StudentBadge, StudentMission, DailyProblem, DailyProblemResponse | gamification_* or retired: decision pending (§2 "not a game") |

3. **Backup first.** Atlas on-demand snapshot plus `mongodump` to encrypted object storage, kept at least 30 days after cut-over.
4. **ETL.** An idempotent, re-runnable script (Mongo → Postgres), per tenant, in dependency order.
5. **Validation** (automated, must pass before cut-over): row counts per collection and per school; foreign-key integrity; sampled field-level checksums; scores recomputed from responses equal stored scores; the tenant-isolation test suite run against Postgres.
6. **Staging rehearsal** on a restored Atlas snapshot, timed, at least twice.
7. **Cut-over:** short read-only window, final incremental ETL, switch the API, smoke tests per role.
8. **Rollback:** the old API and MongoDB stay deployable. Writes made after cut-over would be lost on rollback unless a reverse sync is built; the decision on reverse sync is part of approval.
9. MongoDB is deleted only after production sign-off and the retention period.

## Phase log

### Phase 1: Student experience (done)

**Audit corrections (2026-12-19).** A review of the first version found defects its tests had missed. All are fixed, each with a regression test unless noted:

- Options or questions differing only in symbol case, powers or fractions shared feedback (a student choosing "Co" got the explanation for "CO").
- Tamil tips could repeat the same type, because English and Tamil content offered different types.
- "A. Paris" or "Paris." was treated as disagreeing with the key "Paris", so good feedback was held back.
- Missing Tamil feedback fell back to the interim text even when English feedback was ready.
- Tamil was recorded as the reading language when the student was shown English (would have skewed T11/M11).
- A "Check yourself" choice carried over to the other language's different question.
- The revise line, check question and tips skipped some band or Tamil checks.
- The generation lock (10 min) could expire during a slow build with retries (about 12 min), allowing duplicate AI calls.
- Every restart counted stored feedback as new cache hits, ignored the retry back-off, and started all open quizzes' builds at once.
- Class times and batch numbers could be read as the class ("Grade XI - 6 PM" became Class 6).
- Time on a question restarted from zero when an attempt was resumed (server side tested).
- Opening another attempt's result briefly showed the previous one (no dedicated test).

**Delivered**

- **Confidence** (§5): after choosing an answer the student taps Sure, Not sure or Guessed. Saved on the server with the answer, the language the question was read in, and device-measured time on the question. Changing the answer asks again. Confidence without an answer is rejected.
- **Four feedback cases** (§5), chosen on the server when the attempt is graded and stored per answer (`feedbackCase`):
  - Right + Sure: one tip.
  - Right + Not sure/Guessed: why it is right in 2-3 steps, plus a tip.
  - Wrong + Sure: an explanation built on the wrong idea behind the chosen option (your thinking, the idea, a worked step), Check yourself, what to revise next.
  - Wrong + Not sure/Guessed: a simpler explanation from the basics, a worked step, the building block to revise, Check yourself, what to revise next.
  - No confidence given counts as Not sure (the fuller explanation).
- **Verdict** "Not quite. The answer is B." / "Correct. The answer is A.", with no judgemental words.
- **Tip rotation:** a student never gets the same type twice in a row (persisted, so stable across views and languages). Each question has three tips whose types are fixed per class band (`BAND_TIP_TYPES`), so English and Tamil always offer the same ones; all six §5 types are used across the bands.
- **Class bands** 6-8 / 9-10 / 11-12 from the class's grade level or name (default 9-10), fixed on the assignment. The prompt follows the §5 band table; code checks word range, longest sentence and banned words. A failure is regenerated once; a second failure is held for teacher review (`needs_review`) and never shown.
- **Answer-key safety:** the same AI call solves the question; if its answer differs from the key the content is `disputed` and not shown. The prompt contains the key (the same call must explain it), so this is a consistency check, **not** an independent verification; the separate solver call of §3 is Phase 2.
- **Generated once, stored, reused** (§8): one AI call per question × band × language when a quiz is assigned. Key = SHA-256(question fingerprint, band, language, variant, prompt version). The fingerprint follows §8: NFKC, case, spaces, numbers, units, options sorted, correct answer included. One deliberate refinement: case is ignored in ordinary words but kept in symbols (CO / Co, mW / MW), and powers and fractions are marked (10² is not 102), because §8 warns that a wrong reuse shows a child a wrong explanation. Content is shared across schools; a second class in the same band costs no AI calls. **A student's submit or result view never calls the AI** (tested).
- **AI down** (§8): 3 retries per call (slice 2.1a), then interim feedback (the one-line wrong idea, slice 2.1a) and a background sweeper that keeps retrying with back-off. Abandoned locks are taken over; a builder renews its lock before every provider call and stops if it has lost it. After a restart, open assignments are resumed one quiz at a time.
- **Teacher edits win:** content stored with `source = teacher` is never overwritten or regenerated.
- **Read in Tamil** (§5): a button on every question shows Tamil stem and options from stored content (no answer data in that response; tested). The language saved with the answer is the one actually on screen (English when the Tamil isn't ready).
- **Tamil feedback:** a separate AI call per question writes Tamil feedback in Tamil (not translated word for word), checked for Tamil script in every field. If the Tamil isn't ready, the personalised feedback is shown in English with a note. The result page has an English / தமிழ் switch. Noto Sans Tamil is applied to all `lang="ta"` text.
- **Check yourself:** answered once, graded on the server, stored per answer (feeds T13 later).

**Preserved (verified by the existing test suites):** server-side grading, no answers before submit, autosave with sequence numbers, resume after reload, server timers and auto-submit, immutable quiz versions, exam mode, gamification, mastery, tenant isolation.

**Files**

| Area | Files |
|---|---|
| Shared | `shared/src/schemas/feedback.ts` (new), `shared/src/schemas/quiz.ts`, `shared/src/index.ts` |
| Models | `server/src/models/Feedback.ts` (new), `server/src/models/Quiz.ts`, `server/src/models/index.ts` |
| Services | `server/src/services/feedback/prompt.ts`, `validate.ts`, `service.ts`, `view.ts` (new); `server/src/services/ai/fingerprint.ts` (new); `server/src/services/ai/generator.ts`; `server/src/services/exam.ts` |
| Routes, startup | `server/src/modules/student/student.routes.ts`, `server/src/modules/teacher/teacher.routes.ts`, `server/src/server.ts` |
| Client | `client/src/features/student/feedbackUi.tsx` (new), `QuizAttempt.tsx`, `examSession.ts`, `pages.tsx`; `client/src/styles.css`; `client/index.html` |
| Tests | `server/test/feedback.test.ts`, `server/test/feedback-rules.test.ts`, `client/test/feedback.test.tsx` (new); `server/test/learning.test.ts` (one line: the hand-built provider object gains the new method) |

**Database changes** (MongoDB; additive, no backfill, no destructive change)

- `studentanswers`: `confidence`, `language` (default `en`), `timeMs`, `feedbackCase`, `tipType`, `tipAssignedAt`, `check`; new partial index `{studentId, tipAssignedAt}`.
- `quizassignments`: `classBand` (null on older assignments).
- New collection `feedbackcontents`: unique `cacheKey`; indexes `{fingerprint, band, language}`, `{status, nextRetryAt}`.
- Indexes are created by Mongoose on start-up (`autoIndex`), as for every other collection.

**API changes** (all backward compatible)

| Endpoint | Change |
|---|---|
| `PUT /api/student/attempts/:id/answers` | Optional `confidence` (`sure`/`not_sure`/`guessed`/null), `language` (`en`/`ta`), `timeMs`. Omitted → stored confidence unchanged. |
| `GET /api/student/attempts/:id` | Each question also returns `confidence`, `language` and `timeMs`. |
| `GET /api/student/attempts/:id/result?lang=en\|ta` | New optional `lang`; each answered question's `feedback.personal` holds the personalised feedback; `feedbackLanguage`. Existing fields unchanged. |
| `GET /api/student/attempts/:id/translations?lang=ta` | **New.** Translated stems and options only. |
| `POST /api/student/attempts/:id/check` | **New.** `{questionId, selectedOptionId, language}`; one answer per question. |
| `POST /api/teacher/quizzes/:id/assign` | Response adds `classBand`; starts background feedback generation. |

**Deployment requirements**

- No new infrastructure or environment variables. AI provider configuration as today.
- **AI cost:** each new assignment costs at most 2 calls per question per new class band (English and Tamil), and 0 when the same question was already assigned in that band anywhere. Calls are logged in `AIUsageLog` with feature `feedback_generation` (hits and misses), so they appear on the admin AI page.
- Assignments created before this release have no class band and no generated feedback; their students get interim feedback (the existing explanation). Generating feedback for them is a deliberate, cost-bearing backfill and has not been run.
- Generation runs inside the API process (like quiz generation today). A restart resumes open assignments' builds and the sweeper retries failures every minute. Phase 2 moves this to a BullMQ worker.

**Known limitations**

- The Tamil interface labels (confidence choices, section headings, verdicts) and all AI-written Tamil need review by a Tamil-speaking academic before the pilot. Tamil quality is only checked mechanically (Tamil script present).
- Feedback that fails the class-band checks twice (`needs_review`) or is `disputed` is held back, and students get interim feedback. The teacher screen to review and correct it comes in Phase 2.
- Only the `standard` variant: §5's "a strong student gets less hand-holding, a struggling one more" needs mastery-based variants (later phase).
- Confidence does not yet change mastery or any parameter (§6 "Guessed right answers not counted" applies when T1 is built in Phase 4). No business logic was changed silently.
- Quotas don't apply to feedback generation (assignment must not fail on a quota); cost is visible in usage logs.
- Existing teacher options are unchanged: *INSTANT* feedback mode still shows correctness before submit (it conflicts with §5 "No correct answer is shown before the student submits"; decision needed), and *SCORE_ONLY* quizzes show no personalised feedback.
- Lock is MongoDB-based (same proven pattern as quiz generation; concurrent builds make one call per key, tested). The Redis lock of §8 comes in Phase 2.
- Device time per question is informational and approximate in list mode; time spent after the last change to an answer is not sent.
- Wrong-idea labels typed by a teacher are part of the prompt but, as §8 defines it, not of the cache key: the first school's wording shapes the shared explanation. A teacher's edit will apply only to their own school and never change the shared explanation (decided 2026-12-19; built in slice 2.4).
- *Resolved in slice 2.1a:* interim feedback showed the teacher-approved explanation, not the one-line wrong idea (§8).

### Phase 2: AI generation and caching (in progress)

Built in slices; each is tested and documented before the next.

| Slice | Scope | Status |
|---|---|---|
| 2.1 | Independent answer check that blocks publishing | Done |
| 2.1a | Corrections: approved questions only in student practice; interim feedback and retries as §8 | Done |
| 2.2a | PDF uploads to 20 MB, up to 50 selected pages per quiz, SHA-256 extraction reuse | Done |
| 2.2b | Photos, DOCX, pasted text, Tamil OCR | Done |
| 2.3a | Question details: concept, Bloom level, class band, source page | Done |
| 2.3b | Approved questions from the question bank used first, AI only for the shortfall | Done |
| 2.3c | Defaults (30/50/20 difficulty mix, shuffled order); settings lock when the first student starts | Done |
| 2.3d | True/false questions | Done |
| 2.3e | Numeric answers (decided 2026-12-19) | Done |
| 2.4 | Teacher review of held feedback; teacher edits kept per school (decided 2026-12-19); reports (3 hide an explanation) | Done (before 2.3) |
| 2.5 | Redis locks and a separate BullMQ worker | Deferred by decision (2026-12-19); see below |
| 2.6 | Database driver security update | Done |

#### Slice 2.1: independent answer check (§3)

- A separate AI call solves every AI-written question. Its prompt contains only the subject, stem and options: never the key, the explanation or the wrong-idea labels (tested).
- Checks start in the background when a quiz is saved, up to 10 questions per call. Publishing runs any that are missing and waits at most 25 seconds.
- Publishing is refused (`409 ANSWER_CHECK_REQUIRED`) while a solution differs from the key, finds no single right option, or could not be obtained. The teacher corrects the question or confirms the answer. A confirmation covers that exact question and answer, lapses on any edit, and is written to the audit log.
- Solutions are stored per question without its answer, so correcting a key needs no new AI call, and the same question is solved once across schools.
- Questions a teacher writes by hand are not checked.

**Database** (additive): new collection `answerchecks` (unique `key`); optional `questions.answerConfirmedFor` on quizzes and versions.

**API:** new `GET /api/teacher/quizzes/:id/answer-checks` and `POST /api/teacher/quizzes/:id/questions/:qid/confirm-answer`; `POST …/publish` can now return `409 ANSWER_CHECK_REQUIRED`. Regenerated questions include `sourceQuestionId`.

**Deployment:** no new services or variables. Adds about one AI call per 10 new AI-written questions, logged as `answer_check` in AI usage.

**Known limitations:** drafts created before this release are checked at their next publish. The check uses the same model as generation, so both can make the same mistake; the 99 % accuracy target (§11) still needs the 450-question test set. The checks don't count towards AI quotas.

#### Slice 2.1a: corrections after the 2026-12-19 decisions

- **Student practice uses only teacher-approved questions** (§3). "Revise my mistakes" no longer generates questions. It uses past mistakes, then approved questions on the same topics from the school's published quizzes. With fewer than 5, the student sees how many there are and that the teacher can add more; teachers add them by generating and publishing a quiz on the topic, as today.
- AI questions that earlier releases gave students are withheld from unfinished sessions, reviews, flashcards and the study plan. Nothing is deleted: answered ones stay in the student's history, and a withheld question returns if it is missed in a published quiz.
- **Interim feedback** (§8) is the one-line wrong idea behind the option the student chose. The approved explanation is used only where there is no wrong idea: right answers, and options the teacher left unlabelled.
- **"Retry 3 times"** (§8) now means the first call plus 3 retries. It was 3 calls in total for feedback, answer checks and question generation.

**Database:** no change. **API:** the result's `feedback.personal` can contain `wrongIdea` in place of `interim`.

**Deployment:** no new services or variables. During an AI outage each request makes at most one more call than before.

**Known limitation:** wrong ideas are stored in English, so interim feedback is in English even when Tamil was requested (the page says so).

#### Slice 2.2a: PDF uploads (§3, §8)

- PDFs up to 20 MB (was 15 MB), of any length (was the first 300 pages).
- A quiz uses at most 50 pages. Files up to 50 pages work as before. For longer files the teacher enters the pages ("12-30, 45"), and only those are read; scanned pages go through OCR in the background as before.
- Extracted pages are stored by the file's SHA-256. The same file uploaded again, by anyone, is not read again. Only the text is shared: a teacher reaches it through their own upload, and no school sees another's files or titles.
- Existing uploads keep working and keep their text. One longer than 50 pages now needs a page selection before it is used for a new quiz.

**Database** (additive): new collection `extractedpages` (unique `fileHash` + `page`); optional `learningmaterials.fileHash` and `requestedPages`. Older uploads get their hash the next time they are processed; no backfill.

**API:** new `POST /api/teacher/materials/:id/pages` `{pages}`. `POST /api/ai/quizzes/generate` accepts at most 50 pages, and returns 400 when a long file has no selection or the pages have not been read.

**Deployment:** no new services or variables. Files stay in GridFS, so larger uploads use more Atlas storage (512 MB on the free tier). Uploads are held in memory while they are processed: allow for 20 MB per simultaneous upload.

**Known limitations:** stored page text is kept when a material is deleted, because other uploads of the file may use it. Text quality of 20 MB files on the production instance size has not been load-tested.

#### Slice 2.2b: photos, Word files, pasted text, Tamil OCR (§3)

- **Photos:** up to 10 JPG or PNG photos per upload. The browser shrinks them first to save mobile data. They are turned upright and stored as one PDF, one page per photo, so viewing, OCR and reuse work as for any PDF.
- **Word (.docx) files and pasted text** are split into parts of about a page (3,000 characters), which are selected like pages. The older .doc format is not accepted.
- **OCR reads English and Tamil together.** In a trial on rendered pages, Tamil confidence rose from 11 to 94 and English stayed at 95, with no extra time.
- Files are recognised by content, not by name. Word files that would unpack to more than 100 MB and photos over 50 megapixels are refused. One upload request is limited to 20 MB in total.

**Database** (additive): optional `learningmaterials.kind` (`pdf` by default, `docx`, `text`).

**API:** `POST /api/teacher/materials` also accepts a .docx `file`, or `photos`; new `POST /api/teacher/materials/text` `{text, title?, subjectName?}`. Materials include `kind`.

**Deployment:** two new packages, installed by the normal build: `mammoth` (Word text) and `@tesseract.js-data/tam` (Tamil OCR data, bundled, nothing is downloaded at run time). No new services or variables. OCR copies its language files (about 4 MB) to the temporary folder once per start.

**Known limitations:** text only: equations, diagrams and tables in Word files and photos are not understood. PDFs whose Tamil uses old non-Unicode fonts contain unreadable text and are not detected; upload photos of those pages instead. iPhone HEIC photos are accepted only when the browser converts them to JPG.

#### Slice 2.3a: question details (§3)

- The AI gives every question a **concept** (free text until the concept map of Phase 3), a **Bloom level** (remember, understand, apply, analyse) and, for questions from a file, the **source page**. The **class band** is what the teacher picks under "Written for class"; the questions are then written for that class.
- Teachers see and can change the concept, level and class of each question. Students never receive these details.
- A detail that is missing or wrong (an unknown level, a page that was not selected) is left empty; the question is kept.

**Database** (additive): optional `conceptTag`, `bloomLevel`, `classBand`, `sourcePage` on `questions` and on the questions in `quizzes` and `quizversions`. Older questions simply have none.

**API** (backward compatible): optional `classBand` in `POST /api/ai/quizzes/generate`; the four optional fields on questions in teacher responses and quiz saves.

**Deployment:** no new packages, services or variables. The question prompt version is now `mcq-v3`, so question sets cached before this release are not reused: the first request for each topic calls the AI once more. Existing quizzes and the question bank are unaffected.

**Known limitations:** the details are the AI's own labels and their accuracy has not been measured. For Word files and pasted text, "page" means the part shown in the page picker. If the AI writes a question that is already in the bank word for word, the bank copy and its details are used.

#### Slice 2.3b: question bank first (§3)

- **Approved** means a teacher has published the question without changing its text, options or answer. Publishing records this on the bank question.
- A request by topic first takes approved questions with the same subject, topic, language, difficulty, number of options and (if chosen) class band. The AI writes only the missing ones and is told which questions to avoid. The teacher still reviews the whole quiz before publishing.
- **Privacy:** questions made from a school's files or instructions are offered only within that school. If any of them is used in a request, the new questions written for that request stay private too.
- If the AI is down, the approved questions are returned with a warning instead of an error.
- Requests from a file or with instructions always need new questions, so they do not use the bank.
- When the super admin invalidates a cached set, its questions are flagged and no longer offered.

**Database** (additive): optional `approvedKey` and `approvedAt` on `questions`, with an index; `bankCount` on `generationjobs`.

**API** (backward compatible): `GET /api/ai/jobs/:id` also returns `bankCount`.

**Deployment:** no new packages, services or variables. Questions published before this release count as approved only after running, once and optionally, `node dist/scripts/backfill-question-bank.js` on the server. It only adds the approval and can be repeated safely. It has not been run on production.

**Known limitations:** topics are matched by name, not by meaning. The same request gives the same questions, so a second quiz on a topic repeats them until the teacher regenerates or removes some. Questions a teacher wrote or edited are not added to the bank.

#### Slice 2.3c: defaults (§3)

- **Mixed difficulty** is the default for new quizzes: 30% easy, 50% medium, 20% hard (10 questions: 3, 5 and 2). Each question keeps its own difficulty. Bank questions count towards the mix. Teachers can still choose one difficulty.
- **Shuffled order** is on by default for new quizzes. Each attempt has its own question order, which stays the same through reloads, forward-only navigation and the result page. The options of a question are not shuffled, because the feedback names them by letter.
- **Settings lock:** no change was needed. Students always keep the published version they were assigned; later changes become a new version for new assignments.

**Database** (additive): `shuffleQuestions` on `quizzes` and `quizversions` (off when missing); `difficulty` of a quiz may be `Mixed`.

**API** (backward compatible): `difficulty: "Mixed"` in generation requests and quiz settings; `shuffleQuestions` in quiz settings, off when not sent.

**Deployment:** no new packages, services or variables. Deploy the server before the client: an older server refuses `Mixed`. Once Mixed quizzes exist, do not roll the server back to an earlier version, because it cannot save changes to them. Existing quizzes keep their difficulty and order.

**Known limitations:** the AI labels each question's difficulty itself, so the real mix can differ from the request; teachers see and can change it. The 30/50/20 split is fixed in the code until the super-admin settings of Phase 6.

#### Slice 2.3d: true/false questions (§3)

- Under "Question type" the teacher chooses multiple choice or true/false for the whole request. A true/false question is a statement with the options True and False in the quiz language. The answer check, the question bank, mixed difficulty, feedback and regenerating one question all work as for other questions.
- Multiple choice with four options stays the default. The quiz editor shows a notice when more than half of a quiz is true/false; it does not block publishing.

**Database:** no change. **API** (backward compatible): `questionType: "true_false"` in `POST /api/ai/quizzes/generate`; `optionCount` is then ignored.

**Deployment:** no new packages, services or variables. Deploy the server before the client.

**Known limitations:** one request makes one type; to mix types, add true/false questions by hand. Guessing is right half the time.

#### Slice 2.3e: numeric answers (§3)

- **The student types a number.** The unit is always shown next to the box. An answer that cannot be read as one number ("abc", "1,5", "20 + 5") is pointed out at once and not saved.
- **Exact by default.** Values are compared as exact fractions, so 20, 20.0, 40/2 and 2 × 10^1 are equal, and 0.33 is not 1/3. There is no built-in tolerance. A teacher can allow a difference for one question; the AI never sets one.
- **Units.** A wrong unit is always marked wrong. A missing unit is wrong only when the teacher ticks "Students must write the unit too". Common spellings are accepted (cm², cm2, sq cm; Rs., ₹, rupees). Units are not converted: 0.2 m is not accepted for 20 cm. If only the unit is wrong, the feedback says so.
- **Check and approval.** The answer check solves the question without being shown the answer. If it gets another number, publishing is blocked until the teacher corrects or confirms it. Students receive numeric questions only from a published quiz.
- **Feedback.** The four cases, the class bands and Tamil work as for other questions. No option stands for a wrong number, so "wrong but sure" gets the explanation from the basics instead of one about a particular wrong idea.
- **The answer is never sent to students** before they may see it, only the unit.

**Database** (additive): optional `numeric` {answer, tolerance, unit, unitRequired} on `questions` and on the questions in `quizzes` and `quizversions`. The answer text is also the question's only option. What the student typed is stored in `studentanswers.selectedOptionId`. No migration.

**API** (backward compatible): `questionType: "numeric"` in `POST /api/ai/quizzes/generate`; optional `numeric` on questions in teacher requests and responses; `numericAnswer` in `confirm-answer`; `numeric: {unit, unitRequired}` on a student's question, and `correctAnswer` and `unitProblem` in its feedback.

**Deployment:** no new packages, services or variables. Deploy the server before the client. **Once a numeric quiz is published, do not roll the server back to an earlier version:** it would show students the only option, which is the answer. See [deploy.md](deploy.md).

**Known limitations:** numeric questions are used in quizzes only; practice, reviews, flashcards and the problem of the day need options. One request makes one type; to mix types, use "Add number question" in the editor. A unit the portal does not know must be typed as the teacher wrote it. The quality of numeric questions and solutions from the real AI has not been measured.

#### Slice 2.4: teacher review, school versions, reports (§5, §8)

- **Explanations page** (quiz editor → Review explanations, once the quiz is assigned): every explanation of the quiz per language and class band. Those that need the teacher come first: failed the class-band checks twice (with the reasons), the AI disagrees with the answer key, or hidden after reports.
- **Edits belong to the school.** A teacher's version is stored separately, per school. The shared AI explanation is only read, so other schools are unaffected. Within the school it is used wherever the same question, band and language appear, including other teachers' quizzes. It can be removed to go back to the shared one.
- **Held-back drafts** open in the editor as a starting point. All parts must be filled in; the word and sentence limits are not enforced on teachers.
- **Report a mistake:** a student can report an explanation once. Three reports **in one school** hide it there (students get interim feedback) and the teacher is notified. It returns when a teacher corrects it or marks it correct, which also clears the reports.

**Database** (additive): new collection `schoolfeedbacks`, unique `{institutionId, cacheKey}`. `feedbackcontents` is unchanged.

**API:** `GET /api/teacher/quizzes/:id/explanations`; `PUT` and `DELETE .../explanations/:key`; `POST .../explanations/:key/keep`; `POST /api/student/attempts/:id/report` `{questionId, language}`. `feedback.personal` may include `reported`. Teacher actions are written to the audit log.

**Deployment:** no new packages, services or variables. Deploy the server before the client, or the new buttons fail until it is up.

**Known limitations:** reports are counted per school, so one school's reports never hide an explanation elsewhere; a fault in a shared explanation has to be reported in each school (a super-admin view belongs to Phase 6). An explanation still being prepared cannot be written by hand. If a teacher changes a check question a student has already answered, that student sees the new question with their old choice. Bumping the feedback prompt version creates new explanations, and school versions of the old ones are then no longer used.

#### Slice 2.5: Redis and BullMQ (deferred)

Decision of 2026-12-19: keep the MongoDB locks and add no new service for now. The requirement in §8 (one AI call when 45 students need the same content) is already met and tested.

**How it works today:** a unique key in MongoDB makes the first caller the owner; others wait or reuse the result. Locks have a time limit, so another caller takes over after a crash. Jobs run inside the API process.

**Current limitations**

- AI jobs share memory and processor time with the API. A restart fails running question jobs (the teacher tries again); feedback jobs resume by themselves.
- Waiting callers check the database at intervals instead of being told at once.
- Timed work (retries, closing overdue attempts) runs in every API process. This is safe, because each item is claimed first, but it is repeated work when there are several processes.
- Request rate limits are counted per process, so with several processes the real limit is higher.

**Redis becomes necessary when any of these is true**

1. The API runs as more than one process or server (shared rate limits, one scheduler).
2. AI or OCR jobs slow down students' requests, or teachers regularly wait for a queue.
3. Restarts during the day often interrupt question jobs.
4. The nightly export or the re-check scheduler of later phases needs guaranteed, timed jobs.

**What keeps the change small:** callers only use `acquire`, `complete`, `fail` and `waitForEntry` (`services/ai/cache.ts`), `startGeneration`, `queueFeedbackBuild` and `queueAnswerChecks`. Redis would replace the inside of these functions. The stored results stay in MongoDB, so no data has to move.

#### Slice 2.6: database driver security update

| Package | Before | After | Fixes |
|---|---|---|---|
| `mongodb` | 6.20.0 | 7.9.1 | GHSA-qmhq-mh7j-xr7c (critical), GHSA-77w5-j825-v4qm (high), GHSA-c5cf-gf4q-92vj (moderate) |
| `mongoose` | 8.24.7 | 9.13.6 | GHSA-xfcm-rmv3-crmq (high), GHSA-25v4-hrwm-qj9f and GHSA-5554-xpxf-j3jr (moderate) |
| `semver` | 7.8.5, 6.3.1 | 7.8.6, 6.3.2 | GHSA-rfgr-cjwv-66j6 (moderate) |
| `vite` (development only) | 8.3.5 | 8.3.8 | GHSA-p4f5-76q4-ffq7 (critical, development server) |
| `mongodb-memory-server` (tests only) | 10.4.3 | 12.1.0 | its own copy of the old driver |

**Why a major version:** GHSA-qmhq-mh7j-xr7c affects `mongodb+srv://` addresses, which the Atlas setup uses: someone able to forge DNS answers could redirect database traffic. It is fixed only from driver 7.8.0. Mongoose 8 is tied to driver 6.20, so Mongoose 9 is needed.

**Were we exposed?** To the DNS problem, yes. The other driver problems need `timeoutMS` or OIDC sign-in, and the Mongoose ones need `sanitizeFilter` or `sanitizeProjection`; the portal uses none of these.

**Breaking changes checked** (Mongoose 9 migration guide): no `next()` hooks, update pipelines, `background` indexes, UUID fields or numeric ids are used. The deprecated option `new: true` became `returnDocument: 'after'`, with the same result. Stricter types needed more exact type names in the code; queries did not change.

**Database:** no schema, index or data change.

**Old-data check:** the version on `main` filled a throwaway database, then this version opened it, then `main` opened it again. Connecting changed no document and dropped no index. Old passwords, quizzes, drafts, results and stored PDFs worked, an attempt started on the old version was submitted on the new one, and other schools were refused. Run on MongoDB 7.0.24 and 8.3.16.

**Deployment:** needs Node 20.19 or newer (Render uses 22) and MongoDB 4.4 or newer. No new variables. This update alone can be rolled back freely.
