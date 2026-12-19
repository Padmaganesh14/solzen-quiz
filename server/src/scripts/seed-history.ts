import type { Types } from 'mongoose';
import { Quiz, QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer } from '../models';
import { questionHash } from '../services/ai/normalize';
import { gradeAttempt } from '../services/grading';

/* Development-only demo history so the analytics have several weeks of realistic data. */

type Subject = 'maths' | 'science' | 'english';
type Q = { topic: string; q: string; tags?: Array<string | null>; opts: string[]; c: number; e: string };

// `firstCorrect` overrides how many questions the first student gets right (gives the demo a weak topic).
const HISTORY: Array<{ title: string; subject: Subject; subjectName: string; daysAgo: number; firstCorrect?: number; questions: Q[] }> = [
  {
    title: 'Cells and photosynthesis',
    subject: 'science',
    subjectName: 'Science',
    daysAgo: 41,
    questions: [
      { topic: 'Cells', q: 'Which organelle contains the cell’s genetic material?', opts: ['Ribosome', 'Nucleus', 'Cell wall', 'Vacuole'], c: 1, e: 'The nucleus holds the DNA and controls the cell’s activities; ribosomes make proteins.' },
      { topic: 'Cells', q: 'Which structure is found in plant cells but not in animal cells?', opts: ['Cell membrane', 'Mitochondria', 'Cell wall', 'Cytoplasm'], c: 2, e: 'Plant cells have a rigid cellulose cell wall outside the membrane; animal cells do not.' },
      { topic: 'Photosynthesis', q: 'Which gas do plants take in for photosynthesis?', opts: ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Hydrogen'], c: 2, e: 'Plants absorb carbon dioxide and release oxygen as a by-product of photosynthesis.' },
      { topic: 'Photosynthesis', q: 'Where in the leaf does most photosynthesis take place?', opts: ['Palisade mesophyll', 'Xylem', 'Stomata', 'Cuticle'], c: 0, e: 'Palisade mesophyll cells are packed with chloroplasts, so most photosynthesis happens there.' },
    ],
  },
  {
    title: 'Reading comprehension: inference',
    subject: 'english',
    subjectName: 'English',
    daysAgo: 27,
    questions: [
      { topic: 'Inference', q: '“She clutched the umbrella and glanced at the grey sky.” What can you infer?', opts: ['It is sunny', 'She expects rain', 'She is lost', 'She dislikes umbrellas'], c: 1, e: 'Holding an umbrella while looking at a grey sky suggests she expects rain.' },
      { topic: 'Vocabulary', q: 'In “a meticulous plan”, meticulous most nearly means…', opts: ['Careless', 'Very careful', 'Expensive', 'Secret'], c: 1, e: 'Meticulous means showing great attention to detail, so “very careful”.' },
      { topic: 'Inference', q: 'A character slams the door and refuses to speak. Their mood is most likely…', opts: ['Calm', 'Angry', 'Sleepy', 'Proud'], c: 1, e: 'Slamming a door and refusing to talk are typical signs of anger.' },
      { topic: 'Vocabulary', q: 'Which word is closest in meaning to “reluctant”?', opts: ['Eager', 'Unwilling', 'Tired', 'Certain'], c: 1, e: 'Reluctant describes someone who is unwilling or hesitant to do something.' },
    ],
  },
  {
    title: 'Fractions and decimals',
    subject: 'maths',
    subjectName: 'Mathematics',
    daysAgo: 18,
    questions: [
      { topic: 'Fractions', q: 'What is 3/4 + 1/8?', tags: ['adds numerators and denominators', null, 'rounds up to a whole', 'subtracts instead of adding'], opts: ['4/12', '7/8', '1', '5/8'], c: 1, e: 'Convert 3/4 to 6/8, then 6/8 + 1/8 = 7/8.' },
      { topic: 'Decimals', q: 'Write 0.35 as a fraction in simplest form.', tags: ['misplaces the decimal', null, 'confuses 0.35 with 0.6', 'inverts the fraction'], opts: ['35/10', '7/20', '3/5', '7/2'], c: 1, e: '0.35 = 35/100; dividing top and bottom by 5 gives 7/20.' },
      { topic: 'Fractions', q: 'Which fraction is largest?', tags: [null, 'compares denominators only', 'compares numerators only', 'picks the largest denominator'], opts: ['2/3', '3/5', '5/8', '7/12'], c: 0, e: 'As decimals: 0.667, 0.6, 0.625 and 0.583, so 2/3 is the largest.' },
      { topic: 'Decimals', q: 'What is 1.2 × 0.5?', tags: [null, 'ignores decimal places', 'adds a decimal place', 'adds instead of multiplying'], opts: ['0.6', '6', '0.06', '1.7'], c: 0, e: 'Half of 1.2 is 0.6.' },
    ],
  },
  {
    title: 'Ratios and percentages',
    subject: 'maths',
    subjectName: 'Mathematics',
    daysAgo: 9,
    firstCorrect: 1,
    questions: [
      { topic: 'Ratios', q: 'Simplify the ratio 12 : 18.', tags: [null, 'reverses the ratio', 'does not simplify fully', 'divides by 3 only'], opts: ['2 : 3', '3 : 2', '6 : 9', '4 : 6'], c: 0, e: 'Divide both parts by their highest common factor, 6: 12 ÷ 6 = 2 and 18 ÷ 6 = 3, giving 2 : 3.' },
      { topic: 'Ratios', q: 'Flour and sugar are mixed in the ratio 5 : 2. How much sugar goes with 300 g of flour?', tags: ['halves the flour', null, 'multiplies by 5 / 2', 'doubles the flour'], opts: ['150 g', '120 g', '750 g', '600 g'], c: 1, e: 'Each part of flour is 300 ÷ 5 = 60 g, so the sugar is 2 × 60 = 120 g.' },
      { topic: 'Percentages', q: 'A shirt costing ₹800 is reduced by 25%. What is the new price?', tags: ['gives the discount not the price', 'subtracts 25 rupees', null, 'adds the percentage'], opts: ['₹200', '₹775', '₹600', '₹1000'], c: 2, e: '25% of ₹800 is ₹200, so the new price is ₹800 − ₹200 = ₹600.' },
      { topic: 'Percentages', q: 'What percentage is 18 out of 24?', tags: ['uses the part as the percentage', 'uses the whole as the percentage', 'divides the wrong way round', null], opts: ['18%', '24%', '66%', '75%'], c: 3, e: '18 ÷ 24 = 0.75, and 0.75 × 100 = 75%.' },
    ],
  },
  {
    title: 'Forces and motion',
    subject: 'science',
    subjectName: 'Science',
    daysAgo: 2,
    questions: [
      { topic: 'Forces', q: 'What is the unit of force?', tags: ['confuses force with energy', 'confuses force with power', null, 'confuses force with pressure'], opts: ['Joule', 'Watt', 'Newton', 'Pascal'], c: 2, e: 'Force is measured in newtons (N), named after Isaac Newton.' },
      { topic: 'Motion', q: 'A car travels 120 km in 2 hours. What is its average speed?', tags: ['multiplies instead of dividing', null, 'adds distance and time', 'divides by 4'], opts: ['240 km/h', '60 km/h', '122 km/h', '30 km/h'], c: 1, e: 'Speed = distance ÷ time = 120 ÷ 2 = 60 km/h.' },
      { topic: 'Forces', q: 'Which force opposes motion between two surfaces?', tags: ['thinks gravity opposes motion', null, 'confuses friction with magnetism', 'confuses friction with upthrust'], opts: ['Gravity', 'Friction', 'Magnetism', 'Upthrust'], c: 1, e: 'Friction acts between surfaces in contact and opposes their relative motion.' },
      { topic: 'Motion', q: 'If the forces on an object are balanced, the object…', tags: ['balanced means speeding up', 'balanced means turning', null, 'balanced means always stopping'], opts: ['Speeds up', 'Changes direction', 'Keeps a constant velocity', 'Always stops'], c: 2, e: 'Balanced forces produce no acceleration, so the object stays still or keeps a constant velocity.' },
    ],
  },
  {
    title: 'Grammar: tenses',
    subject: 'english',
    subjectName: 'English',
    daysAgo: 1,
    questions: [
      { topic: 'Tenses', q: 'Choose the past perfect: “By noon, she ___ the report.”', opts: ['finishes', 'had finished', 'will finish', 'is finishing'], c: 1, e: 'Past perfect is had + past participle, used for an action completed before another past time.' },
      { topic: 'Tenses', q: 'Which sentence is in the present continuous?', opts: ['He reads daily.', 'He read yesterday.', 'He is reading now.', 'He has read it.'], c: 2, e: 'Present continuous uses am/is/are + -ing for actions happening now.' },
      { topic: 'Agreement', q: 'Pick the correct verb: “Each of the students ___ a book.”', opts: ['have', 'has', 'are having', 'were'], c: 1, e: '“Each” is singular, so it takes the singular verb “has”.' },
      { topic: 'Agreement', q: '“Neither the teacher nor the pupils ___ ready.”', opts: ['is', 'was', 'are', 'be'], c: 2, e: 'With neither…nor, the verb agrees with the nearer subject, “pupils”, so “are”.' },
    ],
  },
];

export async function seedHistory(
  institutionId: Types.ObjectId,
  classId: Types.ObjectId,
  studentIds: Types.ObjectId[],
  subjects: Record<Subject, Types.ObjectId>,
  teachers: Record<Subject, Types.ObjectId>,
  /** Shifts the deterministic score patterns so each institution's demo data differs. */
  variant = 0,
) {
  const ids = ['A', 'B', 'C', 'D'] as const;
  const day = 86400_000;
  const now = Date.now();
  for (const [qi, h] of HISTORY.entries()) {
    const questions = h.questions.map((d, i) => {
      const options = d.opts.map((text, j) => ({ id: ids[j], text, ...(d.tags?.[j] ? { misconceptionTag: d.tags[j]! } : {}) }));
      return { qid: `h${qi}q${i + 1}`, questionHash: questionHash({ question: d.q, options }), question: d.q, options, correctOptionId: ids[d.c], explanation: d.e, topic: d.topic, difficulty: 'Medium' as const, marks: 1 };
    });
    const teacherId = teachers[h.subject];
    const settings = { title: h.title, subjectId: subjects[h.subject], subjectName: h.subjectName, language: 'English', difficulty: 'Medium' as const, marksPerQuestion: 1, negativeMarking: 0, durationMinutes: 15, maxAttempts: 1, immediateFeedback: false, showCorrectAnswers: true, displayMode: 'one' as const };
    const quiz = await Quiz.create({ institutionId, teacherId, ...settings, questions, status: 'published', hasUnpublishedChanges: false, latestVersion: 1, source: { method: 'topic', summary: h.title } });
    const version = await QuizVersion.create({ institutionId, quizId: quiz._id, teacherId, version: 1, ...settings, questions, totalMarks: questions.length });
    quiz.latestVersionId = version._id;
    await quiz.save();
    const assignment = await QuizAssignment.create({
      institutionId,
      quizId: quiz._id,
      quizVersionId: version._id,
      teacherId,
      classId,
      studentIds,
      title: h.title,
      subjectName: h.subjectName,
      startAt: new Date(now - (h.daysAgo + 4) * day),
      dueAt: new Date(now - h.daysAgo * day + 2 * day),
    });
    for (const [si, studentId] of studentIds.entries()) {
      // Deterministic, varied scores; the first student improves steadily over time.
      const correct = si === 0 ? (h.firstCorrect ?? Math.min(4, 2 + Math.floor(qi / 2) - variant)) : (si * 3 + qi * 2 + variant) % 5;
      if (si === studentIds.length - 1 && (qi + variant) % 2 === 1) continue; // occasionally missed
      const answers = new Map(questions.map((q, j) => [q.qid, j < correct ? q.correctOptionId : q.options.find((o) => o.id !== q.correctOptionId)!.id]));
      const r = gradeAttempt(questions, answers, 0);
      const submittedAt = new Date(Math.min(now - 3600_000, now - h.daysAgo * day + ((si * 37) % 9) * 3600_000));
      const attempt = await QuizAttempt.create({
        institutionId,
        assignmentId: assignment._id,
        quizId: quiz._id,
        quizVersionId: version._id,
        studentId,
        classId,
        attemptNumber: 1,
        status: 'submitted',
        startedAt: new Date(submittedAt.getTime() - 9 * 60_000),
        deadlineAt: submittedAt,
        submittedAt,
        score: r.score,
        maxScore: r.maxScore,
        percentage: r.percentage,
        correctCount: r.correctCount,
        incorrectCount: r.incorrectCount,
        unansweredCount: r.unansweredCount,
        topicStats: r.topicStats,
        subjectName: h.subjectName,
      });
      await StudentAnswer.insertMany(
        r.graded.map((g) => ({ institutionId, attemptId: attempt._id, studentId, quizId: quiz._id, qid: g.qid, topic: questions.find((q) => q.qid === g.qid)!.topic, selectedOptionId: g.selectedOptionId, locked: false, isCorrect: g.isCorrect, marksAwarded: g.marksAwarded, answeredAt: submittedAt })),
      );
    }
  }
}
