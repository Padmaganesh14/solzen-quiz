/**
 * Every tunable number for Phase B (mastery and adaptive learning) lives here.
 *
 * Academic mastery is computed only from graded, teacher-assigned quiz attempts. Practice,
 * revision, spaced-repetition reviews and flashcards never change it (the three-scores rule).
 */
export const LEARNING = {
  mastery: {
    /**
     * Exponentially weighted accuracy per (student, subject, topic), over answered questions in
     * time order: m1 = x1; m_n = m_{n-1} + a_n (x_n - m_{n-1}), a_n = max(alpha, 1/n). The first
     * 1/alpha answers are a plain average, after which recent answers weigh more.
     */
    alpha: 0.25,
    /** confidence = 1 - exp(-answered / confidenceScale): ~0.39 after 3 answers, ~0.81 after 10. */
    confidenceScale: 6,
    /** Unanswered questions in a graded attempt count as incorrect. */
    unansweredCountsAsWrong: true,
    /** Fewer answers than this: "not_started" (not enough evidence to call it weak). */
    minAnswered: 3,
    weakBelow: 0.6,
    masteredAt: 0.8,
    /** Mastery needs this much confidence to be called "mastered". */
    masteredMinConfidence: 0.5,
    /** Weak topics shown as revision topics. */
    maxRevisionTopics: 5,
  },
  practice: {
    defaultQuestions: 8,
    /** Weight of a topic = (1 - mastery) + floor, so strong topics still appear occasionally. */
    topicWeightFloor: 0.15,
    /** Mastery assumed for topics the student has never been assessed on. */
    unknownMastery: 0.5,
    /** Starting difficulty by the topic's mastery. */
    startEasyBelow: 0.4,
    startHardAbove: 0.75,
    /** Distinct candidate questions considered per session. */
    poolLimit: 3000,
  },
  revision: {
    defaultDays: 14,
    /** Fewer than this many past mistakes: top up from the bank, then (only if still short) the AI pipeline. */
    minQuestions: 5,
    /** Upper bound on AI-generated questions per revision session. */
    maxGenerated: 5,
  },
  sm2: {
    initialEasiness: 2.5,
    minEasiness: 1.3,
    /** SM-2 quality (0–5) for each outcome. */
    qualityCorrect: 4,
    qualityWrong: 1,
    qualityKnown: 4,
    qualityUnknown: 1,
    /** A newly missed question is first due this many days after the miss. */
    firstReviewDays: 1,
    maxDueItems: 30,
  },
  flashcards: { defaultLimit: 20 },
  planner: { days: 7, maxItemsPerDay: 4, reviewsPerSlot: 10 },
  recommendations: {
    /** Per-institution daily cap on AI recommendation calls; beyond it the rule-based fallback is used. */
    dailyAiCallsPerInstitution: 300,
    maxTopicsInPrompt: 8,
    maxChars: 600,
  },
  misconceptions: {
    /** Most recent graded attempts scanned per request. */
    attemptLimit: 2000,
    top: 15,
  },
} as const;
