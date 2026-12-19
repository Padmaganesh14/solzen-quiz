import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { BLOOM_LEVELS, CLASS_BANDS, CONFIDENCE_LEVELS, CONTENT_LANGUAGES, DIFFICULTIES, FEEDBACK_CASES, NAVIGATION_POLICIES, OPTION_IDS, QUIZ_DIFFICULTIES, RECOVERY_POLICIES, SUBMISSION_REASONS, TIP_TYPES, VIOLATION_POLICIES, VIOLATION_TYPES } from '@portal/shared';
import { numericField } from './numericField';

// `misconceptionTag` labels what a wrong option represents. Students see only the one behind their own wrong answer, as interim feedback after submitting.
const optionSchema = new Schema({ id: { type: String, enum: OPTION_IDS, required: true }, text: { type: String, required: true }, misconceptionTag: { type: String, maxlength: 80 } }, { _id: false });

/** A question as it appears inside a quiz. `qid` is stable across edits so answers can reference it. */
export const quizQuestionSchema = new Schema(
  {
    qid: { type: String, required: true },
    sourceQuestionId: { type: Schema.Types.ObjectId, ref: 'Question' },
    questionHash: { type: String, required: true },
    question: { type: String, required: true },
    options: { type: [optionSchema], required: true },
    correctOptionId: { type: String, enum: OPTION_IDS, required: true },
    explanation: { type: String, required: true },
    topic: { type: String, required: true },
    difficulty: { type: String, enum: DIFFICULTIES, required: true },
    marks: { type: Number, required: true },
    // Teacher-only details; missing on questions saved before they existed.
    conceptTag: { type: String, maxlength: 80 },
    bloomLevel: { type: String, enum: BLOOM_LEVELS },
    classBand: { type: String, enum: CLASS_BANDS },
    sourcePage: Number,
    numeric: numericField,
    /** Fingerprint of the question and answer the teacher confirmed ("Check answer"). Any edit changes the fingerprint, so it lapses. */
    answerConfirmedFor: { type: String },
  },
  { _id: false },
);

const settingsFields = {
  language: { type: String, default: 'English' },
  difficulty: { type: String, enum: QUIZ_DIFFICULTIES, default: 'Medium' },
  marksPerQuestion: { type: Number, default: 1 },
  negativeMarking: { type: Number, default: 0 },
  durationMinutes: { type: Number, default: null },
  maxAttempts: { type: Number, default: 1 },
  immediateFeedback: { type: Boolean, default: false },
  showCorrectAnswers: { type: Boolean, default: true },
  displayMode: { type: String, enum: ['one', 'list'], default: 'one' },
  shuffleQuestions: { type: Boolean, default: false },
  // Examination mode. Versions published before these existed read as undefined: callers fall back
  // to the unrestricted defaults (see examPolicyOf in services/exam).
  passingPercentage: { type: Number, default: 40 },
  navigationPolicy: { type: String, enum: NAVIGATION_POLICIES, default: 'free' },
  requireFullscreen: { type: Boolean, default: false },
  violationPolicy: { type: String, enum: VIOLATION_POLICIES, default: 'WARNING_ONLY' },
  violationLimit: { type: Number, default: 3 },
  recoveryPolicy: { type: String, enum: RECOVERY_POLICIES, default: 'ALLOW_RESUME' },
};

/** Editable working copy owned by a teacher. Students never read this directly. */
const quizSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true },
    subjectId: { type: Schema.Types.ObjectId, ref: 'Subject' },
    subjectName: { type: String, required: true },
    ...settingsFields,
    questions: { type: [quizQuestionSchema], default: [] },
    status: { type: String, enum: ['draft', 'published', 'archived'], default: 'draft' },
    /** True when the draft differs from the latest published version. */
    hasUnpublishedChanges: { type: Boolean, default: true },
    latestVersionId: { type: Schema.Types.ObjectId, ref: 'QuizVersion', default: null },
    latestVersion: { type: Number, default: 0 },
    source: {
      method: { type: String, enum: ['pdf', 'topic', 'topics', 'manual'] },
      summary: String,
      materialId: { type: Schema.Types.ObjectId, ref: 'LearningMaterial' },
    },
    generationJobId: { type: Schema.Types.ObjectId, ref: 'GenerationJob' },
  },
  { timestamps: true },
);
quizSchema.index({ institutionId: 1, teacherId: 1, updatedAt: -1 });
quizSchema.index({ institutionId: 1, status: 1 });
export type QuizDoc = InferSchemaType<typeof quizSchema> & { _id: Types.ObjectId };
export const Quiz = model('Quiz', quizSchema);

/**
 * Immutable snapshot created on publish. Assignments and attempts point here, so later
 * edits to the draft can never change the questions or answer key of a completed attempt.
 */
const quizVersionSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    quizId: { type: Schema.Types.ObjectId, ref: 'Quiz', required: true },
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    version: { type: Number, required: true },
    title: { type: String, required: true },
    subjectId: { type: Schema.Types.ObjectId, ref: 'Subject' },
    subjectName: { type: String, required: true },
    ...settingsFields,
    questions: { type: [quizQuestionSchema], required: true },
    totalMarks: { type: Number, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
quizVersionSchema.index({ quizId: 1, version: 1 }, { unique: true });
export type QuizVersionDoc = InferSchemaType<typeof quizVersionSchema> & { _id: Types.ObjectId };
export const QuizVersion = model('QuizVersion', quizVersionSchema);

const quizAssignmentSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    quizId: { type: Schema.Types.ObjectId, ref: 'Quiz', required: true },
    quizVersionId: { type: Schema.Types.ObjectId, ref: 'QuizVersion', required: true },
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    /** Resolved recipients at assignment time (whole class or a selection). */
    studentIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    wholeClass: { type: Boolean, default: true },
    title: { type: String, required: true },
    subjectName: String,
    startAt: { type: Date, required: true },
    dueAt: { type: Date, required: true },
    closedAt: { type: Date, default: null },
    /** Class band (6-8, 9-10, 11-12) the feedback is written for, fixed when the quiz is assigned. Absent on older assignments. */
    classBand: { type: String, enum: [...CLASS_BANDS, null], default: null },
  },
  { timestamps: true },
);
quizAssignmentSchema.index({ institutionId: 1, studentIds: 1, dueAt: 1 });
quizAssignmentSchema.index({ institutionId: 1, teacherId: 1, createdAt: -1 });
quizAssignmentSchema.index({ quizId: 1 });
export type QuizAssignmentDoc = InferSchemaType<typeof quizAssignmentSchema> & { _id: Types.ObjectId };
export const QuizAssignment = model('QuizAssignment', quizAssignmentSchema);

const topicStatSchema = new Schema({ topic: String, correct: Number, total: Number }, { _id: false });
/** A browser event reported during an examination, stamped with the server's clock. */
const violationSchema = new Schema({ type: { type: String, enum: VIOLATION_TYPES, required: true }, at: { type: Date, required: true }, clientAt: Date, detail: String, counted: { type: Boolean, default: true } }, { _id: false });

const quizAttemptSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    assignmentId: { type: Schema.Types.ObjectId, ref: 'QuizAssignment', required: true },
    quizId: { type: Schema.Types.ObjectId, ref: 'Quiz', required: true },
    quizVersionId: { type: Schema.Types.ObjectId, ref: 'QuizVersion', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    attemptNumber: { type: Number, required: true },
    status: { type: String, enum: ['in_progress', 'submitted'], default: 'in_progress' },
    startedAt: { type: Date, default: () => new Date() },
    /** Hard deadline: min(start + duration, assignment due date). */
    deadlineAt: { type: Date, required: true },
    submittedAt: Date,
    autoSubmitted: { type: Boolean, default: false },
    score: { type: Number, default: 0 },
    maxScore: { type: Number, required: true },
    percentage: { type: Number, default: 0 },
    correctCount: { type: Number, default: 0 },
    incorrectCount: { type: Number, default: 0 },
    unansweredCount: { type: Number, default: 0 },
    topicStats: { type: [topicStatSchema], default: [] },
    subjectName: String,
    /* Examination mode */
    instructionsAcceptedAt: Date,
    /** SHA-256 of the key held in memory by the one exam page allowed to write to this attempt. */
    sessionKeyHash: { type: String, select: false },
    sessionIssuedAt: Date,
    resumeCount: { type: Number, default: 0 },
    /** Furthest question reached; in sequential mode earlier questions are frozen. */
    currentIndex: { type: Number, default: 0 },
    violations: { type: [violationSchema], default: [] },
    violationCount: { type: Number, default: 0 },
    lastViolationAt: Date,
    submissionReason: { type: String, enum: SUBMISSION_REASONS },
    terminated: { type: Boolean, default: false },
    terminationReason: String,
    terminatedAt: Date,
    /** Null when the quiz has no pass mark. */
    passed: { type: Boolean, default: null },
  },
  { timestamps: true },
);
quizAttemptSchema.index({ assignmentId: 1, studentId: 1, attemptNumber: 1 }, { unique: true });
// At most one open attempt per student per assignment, enforced by the database.
quizAttemptSchema.index(
  { assignmentId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { status: 'in_progress' }, name: 'one_open_attempt' },
);
quizAttemptSchema.index({ institutionId: 1, studentId: 1, submittedAt: -1 });
quizAttemptSchema.index({ institutionId: 1, quizId: 1, status: 1 });
quizAttemptSchema.index({ status: 1, deadlineAt: 1 }); // overdue-attempt sweep
export type QuizAttemptDoc = InferSchemaType<typeof quizAttemptSchema> & { _id: Types.ObjectId };
export const QuizAttempt = model('QuizAttempt', quizAttemptSchema);

const studentAnswerSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    attemptId: { type: Schema.Types.ObjectId, ref: 'QuizAttempt', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    quizId: { type: Schema.Types.ObjectId, ref: 'Quiz', required: true },
    qid: { type: String, required: true },
    topic: String,
    /** The chosen option's id or, for a numeric question, the answer as typed. */
    selectedOptionId: { type: String, default: null },
    /** Locked answers (immediate-feedback mode) cannot be changed. */
    locked: { type: Boolean, default: false },
    isCorrect: { type: Boolean, default: null },
    marksAwarded: { type: Number, default: 0 },
    answeredAt: Date,
    markedForReview: { type: Boolean, default: false },
    /** Client save sequence of the stored selection; older (retried) saves are ignored. */
    seq: { type: Number, default: 0 },
    /* Phase 1, personalised feedback (requirements v1.0, Section 5). Absent on older answers. */
    /** Sure, Not sure or Guessed; null when the student did not say. */
    confidence: { type: String, enum: [...CONFIDENCE_LEVELS, null], default: null },
    /** Language the question was shown in when answered ("Read in Tamil"; feeds T11 and M11). */
    language: { type: String, enum: CONTENT_LANGUAGES, default: 'en' },
    /** Device-measured time on the question (ms). Informational; never affects marks or timing. */
    timeMs: { type: Number, default: null },
    /** Set when the attempt is graded: one of the four feedback cases. */
    feedbackCase: { type: String, enum: [...FEEDBACK_CASES, null], default: null },
    /** Tip type shown for a right answer (rotated so a student never gets the same type twice in a row). */
    tipType: { type: String, enum: [...TIP_TYPES, null], default: null },
    tipAssignedAt: { type: Date, default: null },
    /** The student's one answer to the "Check yourself" question after a wrong answer (feeds T13). */
    check: {
      type: new Schema({ selectedOptionId: String, isCorrect: Boolean, language: String, answeredAt: Date }, { _id: false }),
      default: null,
    },
  },
  { timestamps: true },
);
studentAnswerSchema.index({ attemptId: 1, qid: 1 }, { unique: true });
studentAnswerSchema.index({ institutionId: 1, quizId: 1, qid: 1 });
// Tip rotation looks up the student's most recent tip.
studentAnswerSchema.index({ studentId: 1, tipAssignedAt: -1 }, { partialFilterExpression: { tipAssignedAt: { $type: 'date' } } });
export const StudentAnswer = model('StudentAnswer', studentAnswerSchema);
