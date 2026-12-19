# Requirements v1.0 checklist

Every requirement in *Solzen Quiz Portal Developer Requirements v1.0* with its current status.
**Done** = implemented and covered by an automated test (named). **Partial** = some of it exists; the gap is stated. **Not started**. Updated at the end of each phase; see [v1-roadmap.md](v1-roadmap.md).

Last updated: Phase 2, slices 2.1-2.4 and 2.6; 2.5 deferred (2026-12-19).

## §1 Product and roles

| Requirement | Status | Evidence / gap |
|---|---|---|
| Four roles: Student, Teacher, Management, Solzen super admin | Partial | Roles exist as `student`, `teacher`, `institution`, `admin`; capabilities differ from §1 (management add users ✓, set school targets ✗; super admin settings ✓, concept map ✗) |
| No coordinator / head-of-department role | Done | Only the four roles exist (`shared/src/schemas/auth.ts`) |
| Question types: MCQ (4 options), true/false, numeric | **Done** | Four-option MCQ is the default. `true-false.test.ts`; `numeric.test.ts` (matching, units, tolerance, answer check, feedback, no answer leak); client `numeric.test.tsx` |
| Boards TN State Board, CBSE, ICSE; Classes 6-12 | Not started | No board field; class band read from grade level (Phase 1). Phase 3 |
| English and Tamil for questions and feedback | Partial | Tamil questions (Read in Tamil) and Tamil feedback: Done (`feedback.test.ts` "Read in Tamil", "serves Tamil feedback"). Tamil interface translation and Tamil OCR: not started |
| Installable PWA for Android and laptops | Not started | Phase 9 |

## §2 Five-minute rule and interface

| Requirement | Status | Evidence / gap |
|---|---|---|
| Teacher tasks fit in 5 minutes; acceptance test with 5 teachers | Not started | Phases 4 and 10 |
| Teacher app: Today, Results, Classes only | Not started | Phase 4 |
| ≤ 3 taps; one primary button at thumb reach; smart defaults; one-screen forms; auto-saved drafts | Not started | Phase 4 |
| Plain words in the interface | Partial | New Phase 1 screens use plain words ("How sure are you?", "Check yourself") |
| Results open on three cards | Not started | Phase 4 |
| Management home: who needs support this week | Not started | Phase 5 |
| Colours #123F32 / #F7F5EE / white / #292D2A / #777C76 / #C6A044 | Partial | Close but different tokens in `tailwind.config.ts`. Phase 9 |
| Status colours with word or icon | Partial | Phase 1 verdicts pair colour with icon and text |
| One sans family, two weights; body 16 px on phones; Noto Sans Tamil | Partial | Noto Sans Tamil on all `lang="ta"` text: Done (Phase 1). Body is 15 px and a serif display font is used: Phase 9. Phase 1 feedback text is 16 px |
| 8-pt grid, 12 px cards, no gradients, no clutter; 150-200 ms motion | Partial | Phase 1 components use 150 ms transitions; existing pages have longer animations and a decorative login illustration. Phase 9 |
| Simple charts with a one-line takeaway | Not started | Phases 4-6 |
| Calm, not a game; small celebrations only | Partial | Gamification (XP, badges, missions) exists; decision pending |

## §3 Making a quiz

| Requirement | Status | Evidence / gap |
|---|---|---|
| Topic with board/class/subject/chapter pre-selected | Partial | Topic and subject only. Phases 2-4 |
| Photos with OCR (English and Tamil), PDF ≤ 20 MB / 50 pages with page range, DOCX, pasted text | **Done** | `materials-pages.test.ts` "accepts a long textbook and reads only the selected pages"; `materials-documents.test.ts` (Word, pasted text, photos, "reads Tamil"); client `quiz-builder-pdf.test.tsx`. Tamil OCR accuracy on real textbook photos: not measured |
| Same file (SHA-256) reuses extraction | **Done** | `materials-pages.test.ts` "reuses text already extracted from the same file, across schools" |
| Per question: stem, options, key, concept tag, Bloom level, difficulty, class band, source page | **Done** (concept is free text until Phase 3) | `question-details.test.ts` "keeps them from the bank to the published version, for teachers only", "drops a detail the AI got wrong…". Accuracy of the labels: not measured. True/false: `true-false.test.ts`. Numeric answers: `numeric.test.ts` |
| Wrong idea per wrong option, from common errors | Done | `misconceptionTag` (existing; `learning.test.ts`) |
| Separate AI call solves the question; "Check answer" blocks publish | **Done** | `answer-check.test.ts` "solves AI-written questions… without showing the solver the key", "blocks publishing when the solution differs, until the teacher confirms"; client `answer-check.test.tsx`. Accuracy itself is unmeasured (§11) |
| Nothing reaches students without teacher approval | **Done** | Quizzes: draft → publish → assign (`quiz-flow.test.ts`). Practice uses approved questions only: `learning.test.ts` "never calls the AI when there are too few", "withholds unapproved AI questions…" |
| AI suggestions for time, difficulty mix, count with one Accept | Not started | Phase 4 |
| Defaults: 10 questions, 30/50/20 mix, feedback after submit, 1 attempt, shuffled | **Done** (question order is shuffled, options are not) | `quiz-defaults.test.ts` "splits 30/50/20 and always adds up", "keeps one order per attempt…" |
| Approved bank questions first; AI only for the shortfall | **Done** (by topic name) | `question-bank.test.ts` "asks the AI only for the shortfall…", "never offers a school’s private questions to another school" |
| Settings lock when first student starts; changes create a new version | **Done** | Students keep the published version they were assigned: `quiz-flow.test.ts` "requires explicit publish and keeps completed attempts on their original version" |

## §4 Readiness for the next topic

| Requirement | Status | Evidence / gap |
|---|---|---|
| Next topic pre-filled in syllabus order | Not started | Phase 3 |
| Concept map with prerequisites; AI-seeded, academic-team checked; teacher suggestions, super admin approval | Not started | Phase 3 |
| 2 readiness questions under "Warm-up for your next class"; not scored; update prerequisite mastery | Not started | Phase 3 |
| Pre-draft next lecture's quiz in background | Not started | Phase 3 |
| T14 card (80 / 60-79 / < 60) naming the missing basic and students | Not started | Phase 3/4 |

## §5 Student experience and feedback

| Requirement | Status | Evidence / gap |
|---|---|---|
| One question per screen; 5-inch phone over 3G | Partial | One-question mode exists (default); 3G performance not measured. Phase 10 |
| Sure / Not sure / Guessed after choosing an answer | **Done** | `feedback.test.ts` "stores Sure / Not sure / Guessed…"; `client/test/feedback.test.tsx` "asks how sure the student is…" |
| Read in Tamil on every question (feeds T11, M11) | **Done** | Button on every question; language saved per answer. `feedback.test.ts` "Read in Tamil"; client test "shows the question in Tamil…" |
| Every answer saved immediately; resume after a dropped connection; auto-submit at time end | Done | Existing autosave and sweeper (`exam.test.ts`) |
| No correct answer shown before submit | Partial | Default behaviour (`exam.test.ts`); the teacher-selectable INSTANT mode still reveals correctness after "Check answer". Decision needed |
| Four feedback cases | **Done** | `feedback.test.ts` "gives each case its own feedback after submit, without calling the AI" |
| Praise names the method, never the child | Partial | Prompt instruction only; not mechanically checked |
| Concept added to re-check (Right + unsure); teacher told (Wrong + Sure, T8) | Partial | Case stored per answer (`feedbackCase`); re-check Phase 8, teacher view Phase 4 |
| Explanation: verdict, your thinking, the idea, worked step, check yourself, next | **Done** | `feedback.test.ts` four-cases test; client result test |
| Verdict wording without "easy"/"obviously" | **Done** | `feedback-rules.test.ts` "writes verdicts…"; banned-word check |
| Tip types; not the same type twice in a row | **Done** | `feedback.test.ts` "never gives the same tip type twice in a row", "still rotates tips when only the Tamil content is ready" |
| Explanations by class band (aim, length, sentence, start, order, example, tips) | **Done** (length, sentence, banned words checked in code; the rest by prompt) | `feedback-rules.test.ts` validation tests; band chosen per class (`feedback.test.ts` 6-8 vs 9-10) |
| Strong student less hand-holding, struggling more | Not started | Needs mastery-based variants |
| Failed checks regenerated once, then sent to the teacher | **Done** | `feedback.test.ts` "regenerates once…", "lets a teacher complete an explanation that failed the checks"; `explanations.test.tsx` |
| Tamil explanations written in Tamil, same rules, not word-for-word | Partial | Separate Tamil generation with the same checks plus a Tamil-script check: Done. Human quality review: pending |
| Re-check 7-10 days later (3-5 questions) | Not started | Phase 8 |
| Report a wrong explanation | **Done** | `explanations.test.tsx` "reports an explanation once"; `feedback.test.ts` "hides an explanation after 3 reports…" |

## §6 The 26 parameters

| Requirement | Status | Evidence / gap |
|---|---|---|
| T1-T14 | Not started | Phase 4. Data captured since Phase 1: confidence (T1, T4, T8), language (T11), time per answer (T9), check answers (T13) |
| M1-M12 | Not started | Phase 5 |
| Thresholds editable by super admin | Not started | Phase 6. Phase 1 band limits are constants in `shared/src/schemas/feedback.ts` |
| Fair-use rules | Not started | Phase 5 |

## §7 Data on our server

| Requirement | Status | Evidence / gap |
|---|---|---|
| Append-only events table with §7 fields and event types | Not started | Phase 7 |
| Immediate send, offline queue with original timestamps, ≤ 1 s write, dashboards ≤ 1 min | Partial | Answers are saved immediately with retry; no persistent offline queue or event log. Phase 7 |
| All parameters computed from the event log | Not started | Phase 7 |
| Nightly pseudonymous Parquet export | Not started | Phase 7 |
| Retention rules | Not started | Phase 10 |

## §8 AI: call once, store forever

| Requirement | Status | Evidence / gap |
|---|---|---|
| Feedback generated when published; a submit never calls the AI | **Done** (generated on assignment, the step that publishes to students) | `feedback.test.ts` "gives each case… without calling the AI" |
| Feedback key: fingerprint + band + language + variant + prompt version | **Done** | `services/feedback/service.ts` `feedbackKey`; `feedback.test.ts` "builds… then reuses it" |
| Fingerprint per §8 (NFKC, case, spaces, numbers, units; sorted options; answer included) | **Done** | `feedback-rules.test.ts` "question fingerprint". Case is kept in symbols (CO / Co) so different questions never share feedback |
| Reworded reuse at embedding similarity ≥ 0.95 | Not started | Needs pgvector or an embedding store. Later |
| One call returns tip, why-right, every wrong option, follow-up question, AI solution | **Done** | `services/feedback/prompt.ts`; Tamil is a second call (key includes language) |
| No duplicate calls (lock per key) | Partial | MongoDB lock: one call per key under concurrent builds (`feedback.test.ts` "makes one AI call per key…", "stops calling the AI once another builder has taken over the row"). Redis 60 s lock: Phase 2 |
| Teacher edits win, never overwritten | **Done** | `feedback.test.ts` "never overwrites feedback written by a teacher", "keeps a teacher’s edit inside their school…" |
| 3 reports hide an explanation | **Done** (counted per school) | `feedback.test.ts` "hides an explanation after 3 reports…" |
| AI down: retry 3 times, interim feedback, keep retrying | **Done** | `feedback.test.ts` "serves interim feedback, retries 3 times, and keeps retrying later"; client test "shows the wrong idea behind the chosen option…" |
| Extraction / question bank / readiness / concept map caches | Partial | Question-set cache exists; others Phases 2-3 |
| Super admin: AI calls, cache hit rate, cost per school per month; ≥ 95 % from cache | Partial | Admin AI page shows calls, hit rate and cost by institution; feedback generation is logged there (`feature: feedback_generation`). Monthly per-school view: Phase 6 |

## §9 Architecture

| Requirement | Status | Evidence / gap |
|---|---|---|
| Next.js PWA | Not started | Decision pending (roadmap) |
| NestJS | Not started | Roadmap |
| PostgreSQL 16 + pgvector, RLS on school_id | Not started | Migration plan in roadmap; tenant isolation enforced in application code today (`tenancy.test.ts`) |
| Redis + BullMQ | Deferred by decision (2026-12-19) | MongoDB locks are kept; conditions for Redis in the roadmap, slice 2.5 |
| S3-compatible storage | Partial | Driver exists; production uses GridFS |
| pdf.js + Tesseract (English and Tamil) | **Done** | `materials-documents.test.ts` "reads Tamil" |
| OpenAI behind AIProvider, called only by a background worker | Partial | Provider interface exists (OpenAI, Gemini, mock); production uses Gemini; calls run in the API process |
| India region | Not started | Infrastructure decision |
| Key tables and REST `/api/v1` endpoints | Partial | Equivalent data in MongoDB; endpoints under `/api/<role>/…` |

## §10 Privacy and security

| Requirement | Status | Evidence / gap |
|---|---|---|
| DPDP consent record per student; block until recorded or exemption confirmed | Not started | Phase 10; lawyer sign-off required |
| No ads, trackers or analytics SDKs on student screens | Done | None in the client (fonts come from Google Fonts; self-hosting recommended in Phase 9) |
| Only question content to the AI; never student data | **Done** | `feedback.test.ts` "sends only question content to the AI"; `learning.test.ts` for recommendations |
| Argon2 passwords | Done | Argon2id in `server/src/services/accounts.ts`; `auth.test.ts` checks the hash is never returned |
| School code + PIN for Class 6-8 | Not started | Phase 10 |
| HTTPS; encrypted files and backups; 30-day daily backups | Partial | HTTPS on Vercel/Render; Atlas encryption and backups depend on cluster plan (not verifiable from code) |
| Audit log for marks, answer keys, consent, settings | Partial | Audit log exists for quiz, member and settings actions; consent pending |

## §11 Performance targets

| Requirement | Status |
|---|---|
| Publish < 5 min; AI draft < 30 s; feedback p95 < 1.5 s; question load < 2 s on 3G, < 300 KB; event ≤ 1 s; 500 submits/min/school; Android 8+ 2 GB; 99.5 % availability; ≥ 99 % key accuracy | Not measured. Phase 10. Phase 1 serves feedback from stored content with two indexed queries per result view; no load test yet |

## §12 Definition of done

| Item | Status |
|---|---|
| 5/5 teachers publish < 5 min | Not started |
| 26 parameters match hand-calculated values | Not started |
| Every action in the event log within 1 s; nightly export | Not started |
| 45 simultaneous submits on an uncached question → exactly 1 AI call | Partial: submits make 0 calls by design (tested); concurrent feedback builds make 1 call per key (tested). Load-level test: Phase 10 |
| Answer-key accuracy ≥ 99 % on 450 questions | Not started |
| Feedback p95 < 1.5 s at 500 submits/min | Not started |
