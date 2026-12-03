/**
 * Seeds demo quizzes, assignments and student activity into an existing institution.
 *
 *   npm run seed:ganesh                 # prewritten questions (no AI needed)
 *   npm run seed:ganesh -- --gemini     # generate question content with Gemini, falling back per quiz
 *
 * Environment (all optional): SEED_INSTITUTION (default "Ganesh Institution"),
 * SEED_TEACHER (default teacher2007), SEED_STUDENT (default ganesh2007), SEED_CLASS (default "GRADE 11"),
 * SEED_PASSWORD (password for accounts the seed creates; default Ganesh@123 — demo use only).
 * Existing accounts keep their passwords. Runs once per institution; refuses NODE_ENV=production.
 */
import { env } from '../config/env';
import { connectDb, disconnectDb } from '../lib/db';
import { seedGanesh } from './seed-ganesh';

if (!env.MONGODB_URI) {
  console.error('MONGODB_URI is not set');
  process.exit(1);
}
await connectDb(env.MONGODB_URI);
try {
  const result = await seedGanesh({
    institutionName: process.env.SEED_INSTITUTION,
    teacherUsername: process.env.SEED_TEACHER,
    studentUsername: process.env.SEED_STUDENT,
    className: process.env.SEED_CLASS,
    password: process.env.SEED_PASSWORD || 'Ganesh@123',
    useGemini: process.argv.includes('--gemini'),
    log: (m) => console.log(m),
  });
  if (result.created) {
    console.table(result.quizzes);
    console.log('Teachers:', result.accounts.teachers.join(', '));
    console.log('Students:', result.accounts.students.join(', '));
    console.log('New accounts use the SEED_PASSWORD (default Ganesh@123); existing accounts keep their passwords.');
  }
} catch (err) {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
