import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Skeleton } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { BookArt } from './BookArt';
import { groupQuizzes, timeLeft, useDueReviews, useNow, useQuizzes } from './data';

const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

export function Welcome() {
  const { user } = useAuth();
  const now = useNow();
  const quizzes = useQuizzes();
  const reviews = useDueReviews();

  const hour = new Date(now).getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const due = quizzes.data ? groupQuizzes(quizzes.data.items, new Map()).due : [];
  const next = due[0];
  const dueReviews = reviews.data?.total ?? 0;

  const summary: string[] = [];
  if (quizzes.data) {
    if (next) summary.push(`You have ${due.length} open quiz${due.length === 1 ? '' : 'zes'}; the nearest has ${timeLeft(next.dueAt, now)}.`);
    else summary.push('You have no quizzes waiting.');
  }
  if (dueReviews) summary.push(`${dueReviews} review question${dueReviews === 1 ? ' is' : 's are'} ready for today.`);

  return (
    <section aria-label="Welcome" className="s-hero grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-4 px-4 py-5 sm:gap-x-8 sm:px-8 md:gap-y-5 md:py-6">
      <div className="col-span-2 min-w-0 md:col-span-1 md:self-end">
        <p className="s-muted text-[13.5px]">
          {longDate.format(now)}
          {user?.institutionName ? ` · ${user.institutionName}` : ''}
        </p>
        <h1 className="mt-1.5 font-display text-[29px] font-semibold leading-[1.15] tracking-[-0.015em] sm:text-[38px]">
          {hello}, <span className="s-gold">{user?.fullName.split(' ')[0]}</span>
        </h1>
        <div className="s-soft mt-2 max-w-[58ch] text-[15.5px]">
          {quizzes.isLoading ? <Skeleton className="h-4 w-64 max-w-full" /> : <p>{summary.join(' ')}</p>}
        </div>
      </div>
      <div className="flex min-w-0 flex-col items-start gap-x-4 gap-y-2 md:col-start-1 md:self-start lg:flex-row lg:items-center">
        <Link to={next ? `/student/quizzes/${next.id}` : '/student/practice'} className="s-btn s-btn-quiet shrink-0 !px-3.5 sm:!px-5">
          Continue learning <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
        <p className="s-muted w-full min-w-0 truncate text-[13px]">{next ? `Next: ${next.title}` : dueReviews ? 'Next: today’s reviews' : 'Next: a practice session'}</p>
      </div>
      <BookArt className="s-book h-auto w-[120px] sm:w-[150px] md:col-start-2 md:row-span-2 md:row-start-1 md:w-[230px] lg:w-[270px]" />
    </section>
  );
}
