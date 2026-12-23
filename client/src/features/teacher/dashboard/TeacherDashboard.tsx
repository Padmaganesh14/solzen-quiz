import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Minus,
  BarChart3,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Crosshair,
  GraduationCap,
  LineChart,
  PieChart,
  Plus,
  Shapes,
  Target,
  TrendingDown,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { Segmented } from "@/components/charts";
import { Button, ErrorState, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { api, errorMessage } from "@/lib/api";
import { formatDate, formatDateTime, formatRelative, pct } from "@/lib/format";
import { initialsOf } from "@/components/layout/AppShell";
import {
  BarCompare,
  ChartPanel,
  DataTableMini,
  Donut,
  Legend,
  TrendChart,
  useChartTheme,
} from "../charts";
import { useTeacherLookups } from "../api";
import { HeroArt } from "./HeroArt";
import {
  classBars,
  completionSummary,
  greeting,
  PERIODS,
  attentionReason,
  classCode,
  trendHeadline,
  upcomingStatus,
  trendPoints,
  upcoming,
  type AnalyticsAssignment,
  type TrendHeadline,
  type UpcomingStatus,
  type AssignmentRow,
  type Filters,
  type Period,
} from "./data";

interface Overview {
  counts: {
    classes: number;
    students: number;
    quizzes: number;
    pendingAssessments: number;
  };
  completionRate: number | null;
  averageScore: number | null;
  needsSupport: Array<{ studentId: string; fullName: string; reason?: string }>;
  upcoming: Array<{
    id: string;
    title: string;
    dueAt: string;
    assigned: number;
    completed: number;
  }>;
}
interface AnalyticsResponse {
  assignments: AnalyticsAssignment[];
  classes: Array<{ name: string; average: number | null; attempts: number }>;
}

const monthShort = new Intl.DateTimeFormat(undefined, { month: "short" });
const shortDate = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});
const longDate = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
});

/* ------------------------------------------------------------------------------------------ */

function Hero({
  overview,
  loading,
  nextDue,
  nextLoading,
}: {
  overview?: Overview;
  loading: boolean;
  nextDue?: AssignmentRow;
  nextLoading: boolean;
}) {
  const { user } = useAuth();
  const first = user?.fullName.split(/\s+/)[0] ?? "";
  const open = overview?.counts.pendingAssessments ?? 0;
  const flagged = overview?.needsSupport.length ?? 0;
  return (
    <section
      aria-labelledby="hero-heading"
      className="t-hero t-rise relative mb-6 overflow-hidden rounded-2xl"
    >
      <div
        aria-hidden
        className="t-hero-glow pointer-events-none absolute inset-0"
      />
      <div className="relative z-10 grid lg:grid-cols-[minmax(0,1fr)_minmax(0,44%)] xl:grid-cols-[minmax(0,1fr)_minmax(0,500px)]">
        <div className="min-w-0 px-5 py-6 sm:px-8 sm:py-8 lg:py-10">
          <p className="t-hero-eyebrow mb-3 text-[11px] font-semibold uppercase tracking-[0.16em]">
            {longDate.format(new Date())}
            {user?.institutionName ? (
              <span className="t-hero-dim"> · {user.institutionName}</span>
            ) : null}
          </p>
          <h1
            id="hero-heading"
            className="font-display text-[28px] font-semibold leading-[1.15] text-[#F7F3EA] sm:text-[34px]"
          >
            {greeting()}, {first}
          </h1>
          <div className="t-hero-text mt-3 max-w-xl text-[14.5px] leading-relaxed sm:text-[15px]">
            {loading || !overview ? (
              <span className="t-hero-skel inline-block h-4 w-64 max-w-full rounded align-middle" />
            ) : (
              <>
                You have{" "}
                <strong>
                  {open === 0
                    ? "no open assessments"
                    : `${open} open assessment${open === 1 ? "" : "s"}`}
                </strong>
                {" and "}
                <strong>
                  {flagged === 0
                    ? "no students flagged for support"
                    : `${flagged} student${flagged === 1 ? "" : "s"} who may need support`}
                </strong>
                .
              </>
            )}
          </div>
          {!nextLoading && nextDue && (
            <Link
              to="/teacher/assignments"
              className="t-hero-chip mt-4 inline-flex max-w-full items-center gap-2 rounded-full py-1.5 pl-2 pr-3 text-[12.5px]"
            >
              <span className="t-hero-chip-dot grid h-5 w-5 shrink-0 place-items-center rounded-full">
                <CalendarClock className="h-3 w-3" aria-hidden />
              </span>
              <span className="min-w-0 truncate">
                <span className="t-hero-dim">Up next · </span>
                {nextDue.title} · due {formatRelative(nextDue.dueAt)}
              </span>
            </Link>
          )}
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link
              to="/teacher/quizzes/create"
              className="t-cta t-cta-primary inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[14px] font-semibold"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Create quiz
            </Link>
            <Link
              to="/teacher/materials"
              className="t-cta t-cta-ghost inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[14px] font-medium"
            >
              <Upload className="h-4 w-4" aria-hidden />
              Upload material
            </Link>
          </div>
        </div>
        {/* The still life has its own column, so it can never sit over the text. */}
        <HeroArt className="t-hero-art pointer-events-none hidden h-auto w-full self-end lg:block" />
      </div>
    </section>
  );
}

/** A thin bar for a 0–100 value. `null` (no data) shows a dashed empty track, never a 0% bar. */
function Meter({
  value,
  label,
  marker,
  compact,
}: {
  value: number | null | undefined;
  label: string;
  marker?: { at: number; label: string };
  /** Hide the marker caption where the surrounding panel already explains it. */
  compact?: boolean;
}) {
  const has = value != null && Number.isFinite(value);
  const v = has ? Math.max(0, Math.min(100, value)) : 0;
  return (
    <div className={compact ? undefined : "mt-4"}>
      <div
        className={clsx(
          "t-meter relative h-1.5 rounded-full",
          !has && "t-meter-empty",
        )}
        role="img"
        aria-label={
          has ? `${label}: ${Math.round(v)}%` : `${label}: no data yet`
        }
      >
        {has && (
          <div
            className="t-meter-fill t-grow absolute inset-y-0 left-0 rounded-full"
            style={{ width: `${v}%` }}
          />
        )}
        {marker && (
          <span
            className="t-meter-mark absolute -top-1 h-3.5 w-[2px] rounded-full"
            style={{ left: `calc(${marker.at}% - 1px)` }}
            title={marker.label}
          />
        )}
      </div>
      {marker && !compact && (
        <p className="mt-1.5 text-[11.5px] text-ink-muted">{marker.label}</p>
      )}
    </div>
  );
}

function Kpi({
  to,
  label,
  value,
  caption,
  icon: Icon,
  loading,
  tone = "teal",
  index,
  children,
}: {
  to: string;
  label: string;
  value: ReactNode;
  caption: ReactNode;
  icon: LucideIcon;
  loading: boolean;
  tone?: "teal" | "gold";
  index: number;
  children?: ReactNode;
}) {
  return (
    <Link
      to={to}
      className="t-kpi t-rise group relative flex min-w-0 flex-col rounded-2xl p-4 sm:p-5"
      style={{ animationDelay: `${60 + index * 60}ms` }}
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={clsx(
            "t-kpi-icon grid h-9 w-9 place-items-center rounded-xl",
            tone === "gold" ? "t-kpi-icon-gold" : "t-kpi-icon-teal",
          )}
        >
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden />
        </span>
        <ArrowUpRight
          className="t-kpi-arrow h-4 w-4 text-ink-muted"
          aria-hidden
        />
      </div>
      <p className="mt-4 text-[13px] font-medium leading-snug text-ink-muted">
        {label}
      </p>
      {loading ? (
        <>
          <Skeleton className="mt-2 h-8 w-20" />
          <Skeleton className="mt-2 h-3.5 w-28" />
        </>
      ) : (
        <>
          <p className="mt-1 text-[28px] font-semibold leading-none tracking-tight text-ink tabular-nums sm:text-[32px]">
            {value}
          </p>
          <p className="mt-2 text-[12.5px] leading-snug text-ink-muted">
            {caption}
          </p>
          {children}
        </>
      )}
    </Link>
  );
}

/** The latest assessment's average with its change from the previous one (whole percentage points). */
function TrendHeadlineView({ h }: { h: TrendHeadline }) {
  const d = h.delta;
  const Icon = d === null ? null : d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : Minus;
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-1.5">
      <p className="text-[30px] font-semibold leading-none tracking-tight text-ink tabular-nums">
        {Math.round(h.latest.average)}%
      </p>
      <div className="min-w-0 pb-0.5 text-[12.5px] leading-snug">
        {Icon && d !== null && (
          <span
            className={clsx(
              "t-delta inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold tabular-nums",
              d > 0 ? "t-delta-up" : d < 0 ? "t-delta-down" : "t-delta-flat",
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {d === 0 ? "No change" : `${d > 0 ? "+" : "−"}${Math.abs(d)} pts`}
            <span className="sr-only"> compared with {h.previous?.title}</span>
          </span>
        )}
        <p className="mt-1 truncate text-ink-muted">
          Latest average · {h.latest.title}
          {d !== null && <span aria-hidden> · vs previous assessment</span>}
        </p>
      </div>
    </div>
  );
}

function Panel({
  title,
  description,
  action,
  children,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={clsx("t-chart-card flex min-w-0 flex-col overflow-hidden rounded-2xl", className)}>
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {description && (
            <p className="mt-0.5 text-[12.5px] text-ink-muted">{description}</p>
          )}
        </div>
        {action}
      </header>
      <div className="flex-1">{children}</div>
    </section>
  );
}

function ViewAll({ to, label = "View all" }: { to: string; label?: string }) {
  return (
    <Link
      to={to}
      className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-forest hover:underline"
    >
      {label} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-4 p-5" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-2 w-full" />
        </div>
      ))}
    </div>
  );
}

function SmallEmpty({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <span className="mb-3 grid h-10 w-10 place-items-center rounded-full bg-forest-50 text-forest">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <p className="text-[14px] font-medium text-ink">{title}</p>
      {description && (
        <p className="mt-1 max-w-xs text-[13px] text-ink-muted">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

const STATUS_LABEL: Record<UpcomingStatus, string> = {
  open: "Open",
  scheduled: "Scheduled",
  completed: "Completed",
};

function UpcomingList({
  rows,
  loading,
}: {
  rows: AssignmentRow[];
  loading: boolean;
}) {
  if (loading) return <ListSkeleton />;
  if (!rows.length)
    return (
      <SmallEmpty
        icon={CalendarCheck}
        title="No quizzes open or scheduled"
        description="Assign a published quiz to a class and it will appear here."
        action={
          <Link to="/teacher/quizzes">
            <Button size="sm" variant="secondary">
              Go to quizzes
            </Button>
          </Link>
        }
      />
    );
  return (
    <ul className="divide-y divide-line">
      {rows.map((a) => {
        const status = upcomingStatus(a);
        const share = a.assigned ? (a.completed / a.assigned) * 100 : 0;
        const due = new Date(a.dueAt);
        return (
          <li key={a.id}>
            <Link
              to={`/teacher/analytics?assignment=${a.id}`}
              className="t-row group flex items-start gap-4 px-5 py-4"
            >
              <span
                className={clsx("t-date", `t-date-${status}`)}
                aria-hidden
              >
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em]">
                  {monthShort.format(due)}
                </span>
                <span className="text-[19px] font-semibold leading-none tabular-nums">
                  {due.getDate()}
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-[14px] font-semibold text-ink group-hover:text-forest">
                      {a.title}
                    </span>
                    <span className="mt-0.5 block truncate text-[12.5px] text-ink-muted">
                      {[a.className, a.subjectName].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className={clsx("t-status", `t-status-${status}`)}>
                    <span className="t-status-dot" aria-hidden />
                    {STATUS_LABEL[status]}
                  </span>
                </span>
                <span className="mt-3 flex items-center gap-3">
                  <span
                    className="block h-1.5 flex-1 overflow-hidden rounded-full bg-ink/[0.07]"
                    role="progressbar"
                    aria-label={`${a.title} submissions`}
                    aria-valuemin={0}
                    aria-valuemax={a.assigned}
                    aria-valuenow={a.completed}
                  >
                    <span
                      className={clsx(
                        "t-grow block h-full rounded-full",
                        status === "completed" ? "bg-gold" : "bg-forest",
                      )}
                      style={{ width: `${share}%` }}
                    />
                  </span>
                  <span className="shrink-0 text-[12.5px] tabular-nums text-ink-soft">
                    <strong className="font-semibold text-ink">
                      {a.completed}
                    </strong>
                    /{a.assigned} submitted
                  </span>
                </span>
                <span className="mt-2 flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  {status === "scheduled"
                    ? `Opens ${formatDateTime(a.startAt)} · due ${formatDateTime(a.dueAt)}`
                    : `Due ${formatDateTime(a.dueAt)} · ${formatRelative(a.dueAt)}`}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function AttentionList({
  rows,
  loading,
}: {
  rows: Overview["needsSupport"];
  loading: boolean;
}) {
  if (loading) return <ListSkeleton />;
  if (!rows.length)
    return (
      <SmallEmpty
        icon={CheckCircle2}
        title="No one flagged"
        description="Students appear here when their average drops below 50% or two quizzes are overdue."
      />
    );
  return (
    <ul className="divide-y divide-line">
      {rows.map((s) => {
        const r = attentionReason(s.reason);
        return (
          <li key={s.studentId}>
            <Link
              to={`/teacher/students?student=${s.studentId}`}
              className="t-row group flex items-center gap-3 px-5 py-3.5"
              aria-label={`${s.fullName}${s.reason ? `, ${s.reason}` : ""}. View student details`}
            >
              <span className="t-alert-avatar grid h-10 w-10 shrink-0 place-items-center rounded-full text-[12.5px] font-semibold">
                {initialsOf(s.fullName)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium text-ink group-hover:text-forest">
                  {s.fullName}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-ink-muted">
                  {r?.kind === "overdue" ? (
                    <Clock3 className="t-alert-icon h-3.5 w-3.5 shrink-0" aria-hidden />
                  ) : (
                    <TrendingDown className="t-alert-icon h-3.5 w-3.5 shrink-0" aria-hidden />
                  )}
                  {r?.kind === "score"
                    ? "Below the 50% support line"
                    : r?.kind === "overdue"
                      ? "Quizzes past their due date"
                      : (r?.text ?? "Needs attention")}
                </span>
              </span>
              {r?.kind === "score" && (
                <span className="t-alert-metric">
                  <strong className="tabular-nums">{Math.round(r.average)}%</strong>
                  <span>average</span>
                </span>
              )}
              {r?.kind === "overdue" && (
                <span className="t-alert-metric">
                  <strong className="tabular-nums">{r.count}</strong>
                  <span>overdue</span>
                </span>
              )}
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-forest" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ClassCards({
  classes,
  bars,
  selected,
  onFocus,
}: {
  classes: Array<{ id: string; name: string; studentCount: number }>;
  bars: Array<{ className: string; average: number | null }>;
  selected: string;
  onFocus: (name: string) => void;
}) {
  return (
    <ul className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2">
      {classes.map((c, i) => {
        const avg = bars.find((b) => b.className === c.name)?.average ?? null;
        const id = classCode(c.name);
        const active = selected === c.name;
        return (
          <li
            key={c.id}
            className={clsx("t-class t-rise", active && "t-class-on")}
            style={{ animationDelay: `${i * 50}ms` }}
          >
            <div className="flex items-start gap-3">
              <span className="t-class-code" aria-hidden>
                {id?.code ?? initialsOf(c.name)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-semibold text-ink">{c.name}</p>
                <p className="mt-0.5 text-[12px] text-ink-muted">
                  {id ? `Section ${id.section} · ` : ""}
                  {c.studentCount} student{c.studentCount === 1 ? "" : "s"}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[17px] font-semibold leading-tight tabular-nums text-ink">
                  {pct(avg)}
                </p>
                <p className="text-[11px] text-ink-muted">
                  {avg == null ? "No results" : "Average"}
                </p>
              </div>
            </div>
            <div className="mt-4">
              <Meter
                value={avg}
                label={`${c.name} average`}
                marker={{ at: 50, label: "Support line at 50%" }}
                compact
              />
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onFocus(c.name)}
                aria-pressed={active}
                className="t-class-focus"
              >
                <Crosshair className="h-3.5 w-3.5" aria-hidden />
                {active ? "Showing in charts" : "Focus charts"}
              </button>
              <Link
                to={`/teacher/students?class=${c.id}`}
                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-forest hover:underline"
                aria-label={`View students in ${c.name}`}
              >
                Students <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------------------------------ */

export function TeacherDashboard() {
  const navigate = useNavigate();
  const theme = useChartTheme();
  const overview = useQuery({
    queryKey: ["teacher", "overview"],
    queryFn: () => api.get<Overview>("/teacher/overview"),
  });
  const lookups = useTeacherLookups();
  const analytics = useQuery({
    queryKey: ["teacher", "analytics"],
    queryFn: () => api.get<AnalyticsResponse>("/teacher/analytics"),
  });
  const assignments = useQuery({
    queryKey: ["teacher", "assignments"],
    queryFn: () => api.get<{ items: AssignmentRow[] }>("/teacher/assignments"),
  });
  const [filters, setFilters] = useState<Filters>({
    period: "all",
    className: "",
  });

  const o = overview.data;
  const classes = useMemo(() => lookups.data?.classes ?? [], [lookups.data]);
  const trend = useMemo(
    () => trendPoints(analytics.data?.assignments ?? [], filters),
    [analytics.data, filters],
  );
  const headline = useMemo(() => trendHeadline(trend.points), [trend]);
  const completion = useMemo(
    () => completionSummary(assignments.data?.items ?? [], filters),
    [assignments.data, filters],
  );
  const bars = useMemo(
    () =>
      classBars(
        analytics.data?.assignments ?? [],
        classes.map((c) => ({ name: c.name, studentCount: c.studentCount })),
        filters.period,
      ),
    [analytics.data, classes, filters.period],
  );
  const next = useMemo(
    () => upcoming(assignments.data?.items ?? []),
    [assignments.data],
  );
  const nextDue = next.find((a) => a.status !== "scheduled");
  const scheduledCount = next.filter((a) => a.status === "scheduled").length;
  const periodLabel = PERIODS.find(
    (p) => p.value === filters.period,
  )!.label.toLowerCase();
  const scopeText = `${filters.className || "All classes"} · ${filters.period === "all" ? "all time" : `due in the last ${periodLabel}`}`;
  const chartsLoading = analytics.isLoading || assignments.isLoading;
  const chartsError = analytics.error || assignments.error;

  return (
    <>
      <Hero
        overview={o}
        loading={overview.isLoading}
        nextDue={nextDue}
        nextLoading={assignments.isLoading}
      />

      {overview.error ? (
        <div className="surface mb-6">
          <ErrorState
            message={errorMessage(overview.error)}
            onRetry={() => overview.refetch()}
          />
        </div>
      ) : (
        <div
          className="mb-8 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4"
          aria-label="Key figures"
          role="group"
        >
          <Kpi
            index={0}
            to="/teacher/students"
            label="Students taught"
            icon={GraduationCap}
            loading={overview.isLoading}
            value={o?.counts.students ?? "—"}
            caption={
              o
                ? `Across ${o.counts.classes} class${o.counts.classes === 1 ? "" : "es"}`
                : ""
            }
          >
            {classes.length > 0 && (
              <div className="mt-4 hidden flex-wrap gap-1.5 sm:flex">
                {classes.slice(0, 2).map((c) => (
                  <span
                    key={c.id}
                    className="t-kpi-tag max-w-full truncate rounded-md px-2 py-0.5 text-[11.5px] font-medium"
                  >
                    {c.name} · {c.studentCount}
                  </span>
                ))}
                {classes.length > 2 && (
                  <span className="t-kpi-tag rounded-md px-2 py-0.5 text-[11.5px] font-medium">
                    +{classes.length - 2} more
                  </span>
                )}
              </div>
            )}
          </Kpi>
          <Kpi
            index={1}
            to="/teacher/assignments"
            label="Open assessments"
            icon={CalendarCheck}
            loading={overview.isLoading || assignments.isLoading}
            value={o?.counts.pendingAssessments ?? "—"}
            caption={
              nextDue
                ? `Next due ${formatRelative(nextDue.dueAt)}`
                : "Nothing open right now"
            }
          >
            {scheduledCount > 0 && (
              <p className="mt-4 hidden items-center gap-1.5 text-[11.5px] text-ink-muted sm:flex">
                <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {scheduledCount} more scheduled
              </p>
            )}
          </Kpi>
          <Kpi
            index={2}
            to="/teacher/assignments"
            label="Completion rate"
            icon={CheckCircle2}
            tone="gold"
            loading={overview.isLoading}
            value={pct(o?.completionRate)}
            caption={
              o?.completionRate == null
                ? "No quizzes assigned yet"
                : "Quizzes submitted, all time"
            }
          >
            <Meter value={o?.completionRate} label="Completion rate" />
          </Kpi>
          <Kpi
            index={3}
            to="/teacher/analytics"
            label="Average score"
            icon={Target}
            tone="gold"
            loading={overview.isLoading}
            value={pct(o?.averageScore)}
            caption={
              o?.averageScore == null
                ? "No submissions yet"
                : "Best attempt per student"
            }
          >
            <Meter
              value={o?.averageScore}
              label="Average score"
              marker={{ at: 50, label: "Support line at 50%" }}
            />
          </Kpi>
        </div>
      )}

      {lookups.data && classes.length === 0 && (
        <div
          className="mb-6 rounded-xl border border-warning/25 bg-warning-50 px-4 py-3 text-[14px] text-ink-soft"
          role="status"
        >
          <span className="font-semibold text-warning">
            No classes assigned.{" "}
          </span>
          Ask your institution to assign you to a class before you can assign
          quizzes.
        </div>
      )}

      <div className="mb-10 grid gap-6 lg:grid-cols-12">
        <Panel
          title="Upcoming quizzes"
          description="Open now or scheduled, soonest due first"
          action={<ViewAll to="/teacher/assignments" />}
          className="lg:col-span-7"
        >
          <UpcomingList rows={next} loading={assignments.isLoading} />
          {assignments.error && (
            <ErrorState
              message={errorMessage(assignments.error)}
              onRetry={() => assignments.refetch()}
            />
          )}
        </Panel>
        <Panel
          title="Students needing attention"
          description="Average below 50% or two or more overdue quizzes"
          action={<ViewAll to="/teacher/students" />}
          className="lg:col-span-5"
        >
          <AttentionList
            rows={o?.needsSupport ?? []}
            loading={overview.isLoading}
          />
        </Panel>
      </div>

      {/* Performance: one filter row drives every chart below it. */}
      <section aria-labelledby="perf-heading">
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h2
              id="perf-heading"
              className="text-[19px] font-semibold tracking-tight text-ink"
            >
              Performance
            </h2>
            <p className="mt-0.5 text-[13px] text-ink-muted">{scopeText}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="dash-class">
              Class
            </label>
            <select
              id="dash-class"
              value={filters.className}
              onChange={(e) =>
                setFilters((f) => ({ ...f, className: e.target.value }))
              }
              className="input h-9 w-auto min-w-[160px] py-0 pr-8 text-[13.5px]"
            >
              <option value="">All classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
            <Segmented
              label="Period"
              value={filters.period}
              options={PERIODS}
              onChange={(period: Period) =>
                setFilters((f) => ({ ...f, period }))
              }
            />
          </div>
        </div>

        {chartsError ? (
          <div className="surface">
            <ErrorState
              message={errorMessage(chartsError)}
              onRetry={() => {
                analytics.refetch();
                assignments.refetch();
              }}
            />
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            <ChartPanel
              className="lg:col-span-8"
              title="Performance trend"
              description="Average score and completion for each assessment, by due date. Select a point for its results."
              headline={headline ? <TrendHeadlineView h={headline} /> : undefined}
              height={280}
              loading={chartsLoading}
              empty={
                trend.points.length === 0
                  ? {
                      icon: LineChart,
                      title: "No results to plot yet",
                      description: trend.withoutResults
                        ? `${trend.withoutResults} assessment${trend.withoutResults === 1 ? " has" : "s have"} no submissions in this view yet.`
                        : "Results appear here once students submit an assigned quiz.",
                    }
                  : null
              }
              legend={
                <Legend
                  items={[
                    { label: "Average score", color: theme.primary },
                    { label: "Completion", color: theme.strong, dashed: true },
                  ]}
                />
              }
              footer={
                trend.points.length === 1
                  ? "Only one assessment has results so far; a trend line appears from the second."
                  : trend.withoutResults
                    ? `${trend.withoutResults} assessment${trend.withoutResults === 1 ? "" : "s"} without submissions ${trend.withoutResults === 1 ? "is" : "are"} not plotted.`
                    : undefined
              }
              table={
                <DataTableMini
                  head={["Assessment", "Due", "Average", "Completion"]}
                  rows={trend.points.map((p) => [
                    p.title,
                    formatDate(p.dueAt),
                    pct(p.average),
                    `${p.completed}/${p.assigned}`,
                  ])}
                />
              }
            >
              <TrendChart
                data={trend.points}
                idKey="id"
                series={[
                  { key: "average", label: "Average score", tone: "primary" },
                  { key: "completion", label: "Completion", tone: "strong" },
                ]}
                xLabel={(p) => shortDate.format(new Date(p.dueAt))}
                tooltipTitle={(p) => p.title}
                tooltipSubtitle={(p) =>
                  `${p.className} · due ${formatDate(p.dueAt)}`
                }
                tooltipExtra={(p) => [
                  {
                    label: "submitted",
                    value: `${p.completed} of ${p.assigned}`,
                  },
                ]}
                onSelect={(p) =>
                  navigate(`/teacher/analytics?assignment=${p.id}`)
                }
                reference={{ y: 50, label: "Support line 50%" }}
              />
            </ChartPanel>

            <ChartPanel
              className="lg:col-span-4"
              title="Quiz completion"
              description="Every student-quiz pair in assessments that have opened"
              height={300}
              loading={chartsLoading}
              empty={
                completion.total === 0
                  ? {
                      icon: PieChart,
                      title: "Nothing assigned in this view",
                      description:
                        "Completion appears once a quiz has opened for a class.",
                    }
                  : null
              }
              table={
                <DataTableMini
                  head={["Status", "Students", "Share"]}
                  rows={[
                    [
                      "Submitted",
                      completion.submitted,
                      pct(
                        completion.total
                          ? (completion.submitted / completion.total) * 100
                          : null,
                      ),
                    ],
                    [
                      "Still open",
                      completion.pending,
                      pct(
                        completion.total
                          ? (completion.pending / completion.total) * 100
                          : null,
                      ),
                    ],
                    [
                      "Missed",
                      completion.missed,
                      pct(
                        completion.total
                          ? (completion.missed / completion.total) * 100
                          : null,
                      ),
                    ],
                  ]}
                />
              }
            >
              <Donut
                center={pct(completion.rate)}
                centerLabel="Submitted"
                unit="students"
                slices={[
                  {
                    label: "Submitted",
                    value: completion.submitted,
                    tone: "primary",
                  },
                  {
                    label: "Still open",
                    value: completion.pending,
                    tone: "highlight",
                    hint: "Not submitted, quiz still open",
                  },
                  {
                    label: "Missed",
                    value: completion.missed,
                    tone: "support",
                    hint: "Not submitted before it closed",
                  },
                ]}
              />
            </ChartPanel>

            <ChartPanel
              className="lg:col-span-7"
              title="Class comparison"
              description={
                filters.className
                  ? `${filters.className} highlighted. Select it again to show all classes.`
                  : "Average best score per class. Select a class to focus the charts on it."
              }
              height={240}
              loading={analytics.isLoading || lookups.isLoading}
              empty={
                bars.length === 0
                  ? {
                      icon: BarChart3,
                      title: "No classes yet",
                      description: "Classes you teach appear here.",
                    }
                  : null
              }
              table={
                <DataTableMini
                  head={["Class", "Average", "Scored submissions"]}
                  rows={bars.map((b) => [
                    b.className,
                    pct(b.average),
                    b.submissions,
                  ])}
                />
              }
            >
              <BarCompare
                data={bars.map((b) => ({
                  label: b.className,
                  value: b.average,
                  detail: `${b.submissions} scored submission${b.submissions === 1 ? "" : "s"}${b.students != null ? ` · ${b.students} students` : ""}`,
                }))}
                valueLabel="Average score"
                reference={{ y: 50, label: "Support line 50%" }}
                selected={filters.className || undefined}
                onSelect={(name) =>
                  setFilters((f) => ({
                    ...f,
                    className: f.className === name ? "" : name,
                  }))
                }
              />
            </ChartPanel>

            <Panel
              title="Your classes"
              description="Average best score per class, against the 50% support line"
              action={<ViewAll to="/teacher/students" label="All students" />}
              className="lg:col-span-5"
            >
              {lookups.isLoading ? (
                <ListSkeleton />
              ) : classes.length === 0 ? (
                <SmallEmpty
                  icon={Shapes}
                  title="No classes assigned"
                  description="Your institution assigns classes to teachers."
                />
              ) : (
                <ClassCards
                  classes={classes}
                  bars={bars}
                  selected={filters.className}
                  onFocus={(name) =>
                    setFilters((f) => ({
                      ...f,
                      className: f.className === name ? "" : name,
                    }))
                  }
                />
              )}
            </Panel>
          </div>
        )}
      </section>
    </>
  );
}
