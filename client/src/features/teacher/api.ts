import { useQuery } from '@tanstack/react-query';
import type { Difficulty, NavigationPolicy, RecoveryPolicy, ViolationPolicy, QuestionDetails, QuizDifficulty } from '@portal/shared';
import { api } from '@/lib/api';

export interface TeacherLookups {
  classes: Array<{ id: string; name: string; subjectIds: string[]; studentCount: number }>;
  /** `mine`: linked to one of the teacher's classes (listed first). */
  subjects: Array<{ id: string; name: string; mine?: boolean }>;
  aiConfigured: boolean;
  aiProvider: 'openai' | 'gemini' | 'mock';
}
export const useTeacherLookups = () => useQuery({ queryKey: ['teacher', 'lookups'], queryFn: () => api.get<TeacherLookups>('/teacher/lookups'), staleTime: 60_000 });

export interface EditableQuestion extends QuestionDetails {
  qid?: string;
  sourceQuestionId?: string;
  question: string;
  /** `misconceptionTag`: teacher-only label for a wrong option. */
  options: Array<{ id: string; text: string; misconceptionTag?: string }>;
  correctOptionId: string;
  explanation: string;
  topic: string;
  difficulty: Difficulty;
  marks: number;
}

export interface QuizSettingsValues {
  title: string;
  subjectId?: string;
  subjectName: string;
  language: string;
  difficulty: QuizDifficulty;
  marksPerQuestion: number;
  negativeMarking: number;
  durationMinutes: number | null;
  maxAttempts: number;
  immediateFeedback: boolean;
  showCorrectAnswers: boolean;
  shuffleQuestions: boolean;
  displayMode: 'one' | 'list';
  /* Examination mode */
  passingPercentage: number | null;
  navigationPolicy: NavigationPolicy;
  requireFullscreen: boolean;
  violationPolicy: ViolationPolicy;
  violationLimit: number;
  recoveryPolicy: RecoveryPolicy;
}

export interface QuizDetail extends QuizSettingsValues {
  id: string;
  status: 'draft' | 'published' | 'archived';
  hasUnpublishedChanges: boolean;
  latestVersion: number;
  source?: { method?: string; summary?: string };
  questions: EditableQuestion[];
  assignments: Array<{ id: string; className?: string; startAt: string; dueAt: string; students: number }>;
}

export interface Material {
  id: string;
  title: string;
  subjectName?: string;
  originalName?: string;
  sizeBytes?: number;
  pageCount: number;
  textChars: number;
  /** `ready` is shown to teachers as "Completed". */
  status: 'uploaded' | 'processing' | 'ready' | 'needs_ocr' | 'failed';
  /** What a `processing` material is doing right now. */
  stage: 'extracting' | 'ocr' | null;
  progress: { done: number; total: number };
  extractionMethod: 'text' | 'ocr' | 'mixed' | null;
  ocrConfidence: number | null;
  /** Whether this server can run OCR at all. */
  ocrAvailable: boolean;
  error?: string;
  createdAt: string;
  processedAt: string | null;
}

export interface GenerationJobView {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  cacheHit: boolean;
  /** How many of the questions are approved ones from the question bank. */
  bankCount?: number;
  warnings: string[];
  error?: string;
  questions: Array<Omit<EditableQuestion, 'marks' | 'qid'> & { questionHash: string }>;
}
