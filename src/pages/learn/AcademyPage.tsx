import { useMemo, useState } from 'react';

import { useRouter } from '../../routing';
import { Button } from '../../ui/Button';
import {
  LESSON_COUNT,
  LEARN_TRACKS,
  continueLesson,
  countTrackCompleted,
  filterCatalog,
  findFlatLessonById,
  totalCompleted,
} from '../../learn/curriculum';
import { isLessonComplete, resetLearnProgress, useLearnProgress } from '../../learn/progress';
import type { TrackColor, TrackId } from '../../learn/types';
import { PublicHeader } from '../public/PublicHeader';
import { SiteFooter } from '../public/landing/SiteFooter';

const TRACK_TEXT: Record<TrackColor, string> = {
  topic: 'text-topic',
  framing: 'text-framing',
  evidence: 'text-evidence',
  methodology: 'text-methodology',
  finding: 'text-finding',
  question: 'text-question',
  conclusion: 'text-conclusion',
  accent: 'text-accent',
};

const TRACK_BG: Record<TrackColor, string> = {
  topic: 'bg-topic',
  framing: 'bg-framing',
  evidence: 'bg-evidence',
  methodology: 'bg-methodology',
  finding: 'bg-finding',
  question: 'bg-question',
  conclusion: 'bg-conclusion',
  accent: 'bg-accent',
};

function readInitialTrack(): TrackId | 'all' {
  if (typeof window === 'undefined') return 'all';
  const requested = new URLSearchParams(window.location.search).get('track');
  return LEARN_TRACKS.some((track) => track.id === requested) ? (requested as TrackId) : 'all';
}

function goTo(navigate: (to: string) => void, to: string): void {
  navigate(to);
  window.scrollTo(0, 0);
}

export function AcademyPage(): JSX.Element {
  const { navigate } = useRouter();
  const progress = useLearnProgress();
  const [query, setQuery] = useState('');
  const [trackId, setTrackId] = useState<TrackId | 'all'>(readInitialTrack);
  const [confirmReset, setConfirmReset] = useState(false);

  const completedTotal = totalCompleted(progress);
  const pct = LESSON_COUNT > 0 ? Math.round((completedTotal / LESSON_COUNT) * 100) : 0;
  const nextUp = useMemo(() => continueLesson(progress), [progress]);
  const lastVisited = findFlatLessonById(progress.lastLessonId);
  const filtered = useMemo(() => filterCatalog({ query, trackId }), [query, trackId]);
  const filteredLessonCount = filtered.reduce((sum, track) => sum + track.lessons.length, 0);
  const filtering = query.trim().length > 0 || trackId !== 'all';

  const selectTrack = (next: TrackId | 'all'): void => {
    setTrackId(next);
  };

  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <PublicHeader />

      <main className="flex-1">
        {/* Hero */}
        <section className="border-b border-rule">
          <div className="mx-auto w-full max-w-[1400px] px-5 pb-12 pt-14 md:px-10 md:pb-16 md:pt-20">
            <div className="grid gap-10 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] md:items-end">
              <div>
                <p className="m-0 mb-5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  Root Academy
                </p>
                <h1 className="m-0 font-serif text-[42px] font-light leading-[1.04] tracking-[-0.03em] text-ink-strong sm:text-[56px] md:text-[64px]">
                  Learn Root by doing research.
                </h1>
                <p className="mt-6 mb-0 max-w-2xl font-serif text-[19px] leading-[1.55] text-ink-2 md:text-[21px]">
                  Every feature, written as a research process you can follow. Start with the loop, learn each
                  surface, then take one study from a real question to a checked, exportable draft.
                </p>
              </div>

              <div className="flex flex-col gap-4">
                <dl className="m-0 grid grid-cols-3 gap-4 border-t border-rule pt-4">
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Tracks</dt>
                    <dd className="m-0 mt-1 font-serif text-[28px] leading-none text-ink-strong">
                      {LEARN_TRACKS.length}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Lessons</dt>
                    <dd className="m-0 mt-1 font-serif text-[28px] leading-none text-ink-strong">{LESSON_COUNT}</dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Reading</dt>
                    <dd className="m-0 mt-1 font-serif text-[28px] leading-none text-ink-strong">Free</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => goTo(navigate, nextUp.path)}
                    className="inline-flex h-10 items-center rounded-[6px] bg-inverse px-5 font-mono text-[11px] uppercase tracking-[0.08em] text-on-inverse transition-colors hover:bg-accent hover:text-on-accent"
                    data-testid="academy-start"
                  >
                    {lastVisited ? `Continue: ${lastVisited.lesson.title}` : 'Start with the foundations'} →
                  </button>
                  <a
                    href="#tracks"
                    className="inline-flex h-10 items-center rounded-[6px] border border-rule-strong px-4 font-mono text-[11px] uppercase tracking-[0.08em] text-ink transition-colors hover:border-ink"
                  >
                    Browse tracks
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Continue / progress */}
        <section className="border-b border-rule bg-panel-2">
          <div className="mx-auto grid w-full max-w-[1400px] gap-6 px-5 py-8 md:grid-cols-[minmax(0,1fr)_260px] md:items-center md:px-10">
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                  {completedTotal > 0 ? 'Your progress' : 'Begin here'}
                </span>
                <span className="font-sans text-[12px] text-muted">
                  {completedTotal} of {LESSON_COUNT} lessons complete
                  {progress.lastLessonId && lastVisited ? ` · last visited “${lastVisited.lesson.title}”` : ''}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <div
                  className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-sunken-2"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={LESSON_COUNT}
                  aria-valuenow={completedTotal}
                  aria-label="Academy progress"
                >
                  <div
                    className="h-full rounded-full bg-finding transition-[width] duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="w-9 shrink-0 text-right font-mono text-[10px] text-muted">{pct}%</span>
              </div>
              <p className="m-0 font-sans text-[12px] leading-[18px] text-muted">
                Progress is kept in this browser only and is not tied to an account.
              </p>
            </div>
            <div className="flex flex-col items-start gap-2 md:items-end">
              <button
                type="button"
                onClick={() => goTo(navigate, nextUp.path)}
                className="flex w-full flex-col gap-1 rounded-[8px] border border-rule-strong bg-panel p-3.5 text-left transition-colors hover:border-ink md:w-auto md:min-w-[240px]"
                data-testid="academy-continue"
              >
                <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted">
                  {lastVisited && !isLessonComplete(progress, lastVisited.id) ? 'Pick up where you left off' : 'Next lesson'}
                </span>
                <span className="font-serif text-[17px] leading-snug text-ink-strong">{nextUp.lesson.title}</span>
                <span className="font-sans text-[11.5px] text-muted">
                  {nextUp.track.title} · {nextUp.lesson.minutes} min
                </span>
              </button>
              {(completedTotal > 0 || progress.lastLessonId) &&
                (confirmReset ? (
                  <div className="flex items-center gap-2">
                    <span className="font-sans text-[11.5px] text-muted">Clear all progress?</span>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => {
                        resetLearnProgress();
                        setConfirmReset(false);
                      }}
                      data-testid="academy-reset-confirm"
                    >
                      Reset
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmReset(false)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="bg-transparent font-sans text-[11.5px] text-muted underline decoration-rule underline-offset-2 transition-colors hover:text-ink-strong cursor-pointer"
                    data-testid="academy-reset-progress"
                  >
                    Reset progress
                  </button>
                ))}
            </div>
          </div>
        </section>

        {/* How to use the academy */}
        <section className="border-b border-rule">
          <div className="mx-auto grid w-full max-w-[1400px] gap-6 px-5 py-10 md:grid-cols-[220px_minmax(0,1fr)] md:gap-10 md:px-10">
            <h2 className="m-0 font-mono text-[10.5px] uppercase tracking-[0.14em] text-muted">
              How to use the academy
            </h2>
            <div className="grid gap-6 sm:grid-cols-3">
              {[
                {
                  n: '01',
                  title: 'Follow the order — or don’t',
                  body: 'Foundations through Writing follow a real research project. Each lesson stands alone, so jump straight to what you need.',
                },
                {
                  n: '02',
                  title: 'Try it in your own project',
                  body: 'Most lessons end with a short Try it task. Run it on a real project; reading alone will not make the shortcuts stick.',
                },
                {
                  n: '03',
                  title: 'Use the running example',
                  body: 'A study on later school start times appears throughout. All names and numbers in it are illustrative.',
                },
              ].map((item) => (
                <div key={item.n} className="flex flex-col gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-faint">{item.n}</span>
                  <h3 className="m-0 font-serif text-[21px] font-light leading-snug text-ink-strong">{item.title}</h3>
                  <p className="m-0 font-serif text-[15.5px] leading-[1.58] text-ink-read">{item.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Catalog */}
        <section id="tracks" className="scroll-mt-20">
          <div className="mx-auto w-full max-w-[1400px] px-5 py-12 md:px-10 md:py-16">
            <div className="flex flex-col gap-5 border-b border-rule pb-7 md:flex-row md:items-end md:justify-between">
              <div>
                <p className="m-0 mb-2 font-mono text-[10.5px] uppercase tracking-[0.14em] text-muted">
                  Curriculum
                </p>
                <h2 className="m-0 font-serif text-[34px] font-light leading-tight tracking-[-0.02em] text-ink-strong md:text-[40px]">
                  Eight tracks, one research loop
                </h2>
              </div>
              <div className="w-full md:max-w-[340px]">
                <label htmlFor="academy-search" className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                  Search lessons
                </label>
                <div className="relative">
                  <input
                    id="academy-search"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Citations, checks, export…"
                    className="h-9 w-full rounded-[6px] border border-rule-strong bg-panel pl-3 pr-9 font-sans text-[13px] text-ink placeholder:text-faint outline-none transition-colors focus:border-ink-strong"
                    data-testid="academy-search"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[4px] bg-transparent text-muted hover:bg-sunken hover:text-ink-strong cursor-pointer"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Track filters */}
            <div className="mt-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by track">
              <button
                type="button"
                onClick={() => selectTrack('all')}
                aria-pressed={trackId === 'all'}
                className={`h-7 rounded-[6px] border px-2.5 font-mono text-[10px] uppercase tracking-[0.06em] transition-colors cursor-pointer ${
                  trackId === 'all'
                    ? 'border-ink-strong bg-inverse text-on-inverse'
                    : 'border-rule bg-panel text-ink-3 hover:border-rule-strong hover:text-ink-strong'
                }`}
                data-testid="academy-filter-all"
              >
                All tracks
              </button>
              {LEARN_TRACKS.map((track) => {
                const active = trackId === track.id;
                return (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => selectTrack(track.id)}
                    aria-pressed={active}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 font-mono text-[10px] uppercase tracking-[0.06em] transition-colors cursor-pointer ${
                      active
                        ? 'border-ink-strong bg-inverse text-on-inverse'
                        : 'border-rule bg-panel text-ink-3 hover:border-rule-strong hover:text-ink-strong'
                    }`}
                    data-testid={`academy-filter-${track.id}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${TRACK_BG[track.color]}`} aria-hidden="true" />
                    {track.title}
                  </button>
                );
              })}
            </div>

            {filtering && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 font-sans text-[12px] text-muted">
                <span data-testid="academy-result-count">
                  {filteredLessonCount} {filteredLessonCount === 1 ? 'lesson matches' : 'lessons match'}
                  {query.trim() ? ` “${query.trim()}”` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setTrackId('all');
                  }}
                  className="bg-transparent font-sans text-[12px] text-ink underline decoration-rule underline-offset-2 hover:decoration-ink cursor-pointer"
                  data-testid="academy-clear-filters"
                >
                  Clear filters
                </button>
              </div>
            )}

            {filtered.length === 0 ? (
              <div className="mt-10 flex flex-col items-start gap-3 rounded-[10px] border border-dashed border-rule-strong bg-panel-2 px-6 py-10">
                <h3 className="m-0 font-serif text-[24px] font-light text-ink-strong">No lessons match that search.</h3>
                <p className="m-0 max-w-lg font-serif text-[16px] leading-[1.55] text-ink-read">
                  Try a feature name, a card type, or a task such as “citations”, “review” or “methodology”. Or clear
                  the filters and browse every track.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setQuery('');
                    setTrackId('all');
                  }}
                >
                  Show all lessons
                </Button>
              </div>
            ) : (
              <div className="mt-8 flex flex-col gap-6">
                {filtered.map((track) => {
                  const original = LEARN_TRACKS.find((candidate) => candidate.id === track.id) ?? track;
                  const done = countTrackCompleted(progress, original);
                  const total = original.lessons.length;
                  const trackPct = total > 0 ? Math.round((done / total) * 100) : 0;
                  const searchTrimmed = query.trim().length > 0 && track.lessons.length !== original.lessons.length;
                  return (
                    <article
                      key={track.id}
                      id={`track-${track.id}`}
                      className="scroll-mt-24 overflow-hidden rounded-[10px] border border-rule bg-panel"
                      data-testid={`track-${track.id}`}
                    >
                      <div className={`h-[3px] w-full ${TRACK_BG[track.color]}`} aria-hidden="true" />
                      <header className="flex flex-col gap-4 px-5 py-5 md:flex-row md:items-start md:justify-between md:gap-8 md:px-6 md:py-6">
                        <div className="flex min-w-0 gap-4">
                          <span className="mt-1 hidden shrink-0 font-mono text-[11px] tracking-[0.08em] text-faint sm:block">
                            {String(LEARN_TRACKS.findIndex((t) => t.id === track.id) + 1).padStart(2, '0')}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                              <span className={`font-mono text-[10px] uppercase tracking-[0.14em] ${TRACK_TEXT[track.color]}`}>
                                {track.kicker}
                              </span>
                              <span className="font-sans text-[11.5px] text-muted">
                                {total} lessons{searchTrimmed ? ` · showing ${track.lessons.length}` : ''}
                              </span>
                            </div>
                            <h3 className="m-0 mt-1.5 font-serif text-[28px] font-light leading-tight tracking-[-0.015em] text-ink-strong md:text-[32px]">
                              {track.title}
                            </h3>
                            <p className="m-0 mt-2 max-w-2xl font-serif text-[16.5px] leading-[1.58] text-ink-2">
                              {track.summary}
                            </p>
                            <p className="m-0 mt-2 max-w-2xl font-sans text-[12.5px] leading-[18px] text-muted">
                              <span className="font-medium text-ink-3">Outcome:</span> {track.outcome}
                            </p>
                          </div>
                        </div>
                        <div className="w-full shrink-0 md:w-[150px]">
                          <div className="mb-1.5 flex items-baseline justify-between gap-2">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted">
                              Progress
                            </span>
                            <span className="font-sans text-[11.5px] text-muted">
                              {done}/{total}
                            </span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-sunken-2">
                            <div
                              className={`h-full rounded-full ${TRACK_BG[track.color]}`}
                              style={{ width: `${trackPct}%` }}
                            />
                          </div>
                        </div>
                      </header>

                      <ol className="m-0 list-none border-t border-rule p-0">
                        {track.lessons.map((lesson) => {
                          const id = `${track.id}/${lesson.slug}`;
                          const lessonDone = progress.completed.includes(id);
                          const lessonIndex = original.lessons.findIndex((candidate) => candidate.slug === lesson.slug);
                          const href = `/learn/${id}`;
                          return (
                            <li key={lesson.slug} className="border-t border-rule first:border-t-0">
                              <a
                                href={href}
                                onClick={(e) => {
                                  e.preventDefault();
                                  goTo(navigate, href);
                                }}
                                className="group flex items-start gap-3.5 px-5 py-4 transition-colors hover:bg-sunken/50 md:gap-4 md:px-6"
                                data-testid={`lesson-link-${id}`}
                              >
                                <span
                                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-mono text-[10px] ${
                                    lessonDone
                                      ? 'border-finding/40 bg-finding/10 text-finding'
                                      : 'border-rule bg-panel-2 text-muted'
                                  }`}
                                  aria-hidden="true"
                                >
                                  {lessonDone ? '✓' : (lessonIndex >= 0 ? lessonIndex + 1 : '·')}
                                </span>
                                <span className="flex min-w-0 flex-1 flex-col gap-1">
                                  <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                                    <span className="font-serif text-[19px] leading-snug text-ink-strong group-hover:underline">
                                      {lesson.title}
                                    </span>
                                    {lessonDone && (
                                      <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-finding">
                                        Completed
                                      </span>
                                    )}
                                  </span>
                                  <span className="font-sans text-[12.5px] leading-[18px] text-ink-read">
                                    {lesson.summary}
                                  </span>
                                </span>
                                <span className="mt-1 flex shrink-0 items-center gap-2 font-mono text-[10px] text-muted">
                                  <span className="hidden sm:inline">{lesson.minutes} min</span>
                                  <span className="transition-transform group-hover:translate-x-0.5" aria-hidden="true">
                                    →
                                  </span>
                                </span>
                              </a>
                            </li>
                          );
                        })}
                      </ol>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
