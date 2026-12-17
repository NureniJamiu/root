import { useEffect, useMemo, useState } from 'react';

import { useRouter } from '../../routing';
import { Button } from '../../ui/Button';
import {
  countTrackCompleted,
  findFlatLesson,
  lessonNeighbours,
  parseLearnPath,
} from '../../learn/curriculum';
import {
  isLessonComplete,
  markLessonComplete,
  recordLastLesson,
  useLearnProgress,
} from '../../learn/progress';
import type { FlatLesson, TrackColor } from '../../learn/types';
import { PublicHeader } from '../public/PublicHeader';
import { LessonBlocks, trackTextClass } from './LessonBlocks';
import { renderInline } from './inlineText';

const TRACK_LINE: Record<TrackColor, string> = {
  topic: 'bg-topic',
  framing: 'bg-framing',
  evidence: 'bg-evidence',
  methodology: 'bg-methodology',
  finding: 'bg-finding',
  question: 'bg-question',
  conclusion: 'bg-conclusion',
  accent: 'bg-accent',
};

function scrollToSection(id: string): void {
  const el = document.getElementById(`section-${id}`);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function LessonPage(): JSX.Element {
  const { pathname, navigate } = useRouter();
  const parsed = parseLearnPath(pathname);
  const item = parsed ? findFlatLesson(parsed.trackId, parsed.slug) : undefined;

  if (!item) return <LessonNotFound />;
  return <LessonView key={item.id} item={item} navigate={navigate} />;
}

function LessonNotFound(): JSX.Element {
  const { navigate } = useRouter();
  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <PublicHeader />
      <main className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col items-start gap-5 px-5 py-20 md:px-10">
        <p className="m-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Root Academy</p>
        <h1 className="m-0 font-serif text-[38px] font-light leading-[1.08] tracking-[-0.02em] text-ink-strong">
          We could not find that lesson.
        </h1>
        <p className="m-0 font-serif text-[18px] leading-[1.6] text-ink-2">
          The link may be out of date, or the lesson may have moved. The academy catalog lists every track and lesson.
        </p>
        <button
          type="button"
          onClick={() => {
            navigate('/learn');
            window.scrollTo(0, 0);
          }}
          className="inline-flex h-10 items-center rounded-[6px] bg-inverse px-5 font-mono text-[11px] uppercase tracking-[0.08em] text-on-inverse transition-colors hover:bg-accent hover:text-on-accent"
        >
          Back to the academy →
        </button>
      </main>
    </div>
  );
}

interface LessonViewProps {
  readonly item: FlatLesson;
  readonly navigate: (to: string) => void;
}

function LessonView({ item, navigate }: LessonViewProps): JSX.Element {
  const { track, lesson } = item;
  const progress = useLearnProgress();
  const complete = isLessonComplete(progress, item.id);
  const trackCompleted = countTrackCompleted(progress, track);
  const { previous, next } = useMemo(() => lessonNeighbours(item), [item]);
  const [activeSection, setActiveSection] = useState(lesson.sections[0]?.id ?? '');
  const toneText = trackTextClass(track.color);
  const trackLine = TRACK_LINE[track.color];

  useEffect(() => {
    recordLastLesson(item.id);
    window.scrollTo(0, 0);
  }, [item.id]);

  useEffect(() => {
    setActiveSection(lesson.sections[0]?.id ?? '');
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) {
          setActiveSection(visible[0].target.id.replace(/^section-/, ''));
        }
      },
      { rootMargin: '-96px 0px -65% 0px', threshold: 0 },
    );
    for (const section of lesson.sections) {
      const el = document.getElementById(`section-${section.id}`);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [lesson]);

  const go = (to: string): void => {
    navigate(to);
    window.scrollTo(0, 0);
  };

  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <PublicHeader />

      <main className="flex-1">
        <div className="mx-auto w-full max-w-[1400px] px-5 pb-20 pt-7 md:px-10 md:pt-10">
          {/* Breadcrumb */}
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.1em] text-muted">
            <a
              href="/learn"
              onClick={(e) => {
                e.preventDefault();
                go('/learn');
              }}
              className="hover:text-ink-strong transition-colors"
            >
              Academy
            </a>
            <span aria-hidden="true">/</span>
            <a
              href={`/learn?track=${track.id}`}
              onClick={(e) => {
                e.preventDefault();
                go(`/learn?track=${track.id}`);
              }}
              className="hover:text-ink-strong transition-colors"
            >
              {track.title}
            </a>
            <span aria-hidden="true">/</span>
            <span className="text-ink-3 normal-case tracking-normal font-sans text-[12px]">
              Lesson {item.lessonIndex + 1} of {track.lessons.length}
            </span>
          </nav>

          <div className="mt-7 grid gap-10 lg:grid-cols-[minmax(0,1fr)_236px] lg:gap-14">
            <div className="min-w-0 max-w-[760px]">
              {/* Lesson header */}
              <header className="border-b border-rule pb-8">
                <div className="mb-4 flex items-center gap-2.5">
                  <span className={`h-[3px] w-8 rounded-full ${trackLine}`} aria-hidden="true" />
                  <span className={`font-mono text-[10.5px] uppercase tracking-[0.14em] ${toneText}`}>
                    {track.kicker}
                  </span>
                </div>
                <h1 className="m-0 font-serif text-[36px] font-light leading-[1.08] tracking-[-0.02em] text-ink-strong sm:text-[46px]">
                  {lesson.title}
                </h1>
                <p className="mt-4 mb-0 font-serif text-[19px] leading-[1.55] text-ink-2">{lesson.summary}</p>
                <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-sans text-[12px] text-muted">
                  <span>{lesson.minutes} min read</span>
                  <span className="text-faint" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    {trackCompleted} of {track.lessons.length} lessons complete in this track
                  </span>
                  {complete && (
                    <>
                      <span className="text-faint" aria-hidden="true">
                        ·
                      </span>
                      <span className="inline-flex items-center gap-1 font-medium text-finding">
                        <span aria-hidden="true">✓</span> Completed
                      </span>
                    </>
                  )}
                </div>
              </header>

              {/* Objectives */}
              <section
                aria-label="What you will learn"
                className="mt-7 rounded-[8px] border border-rule bg-panel-2 p-4 sm:p-5"
              >
                <h2 className="m-0 mb-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
                  What you will learn
                </h2>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {lesson.objectives.map((objective, i) => (
                    <li key={i} className="flex gap-2.5 font-serif text-[16.5px] leading-[1.55] text-ink-read">
                      <span className={`mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full ${trackLine}`} aria-hidden="true" />
                      <span>{renderInline(objective)}</span>
                    </li>
                  ))}
                </ul>
              </section>

              {/* Sections */}
              <div className="mt-11 flex flex-col gap-12">
                {lesson.sections.map((section) => (
                  <section key={section.id} id={`section-${section.id}`} className="scroll-mt-24">
                    <h2 className="m-0 mb-5 font-serif text-[27px] font-light leading-tight tracking-[-0.01em] text-ink-strong">
                      {section.title}
                    </h2>
                    <div className="flex flex-col gap-5">
                      <LessonBlocks blocks={section.blocks} tone={track.color} />
                    </div>
                  </section>
                ))}
              </div>

              {/* Takeaway + completion */}
              <section className="mt-12 flex flex-col gap-5">
                <div className={`rounded-[8px] border border-rule bg-panel p-4 sm:p-5 border-l-2`}>
                  <div className="mb-2 flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${trackLine}`} aria-hidden="true" />
                    <h2 className={`m-0 font-mono text-[10px] font-medium uppercase tracking-[0.12em] ${toneText}`}>
                      Takeaway
                    </h2>
                  </div>
                  <p className="m-0 font-serif text-[18px] leading-[1.55] text-ink-strong">{lesson.takeaway}</p>
                </div>

                <div className="flex flex-col gap-3 rounded-[8px] border border-rule-strong bg-panel p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="font-sans text-[13.5px] font-semibold text-ink-strong">
                      {complete ? 'You have completed this lesson.' : 'Finished reading?'}
                    </span>
                    <span className="font-sans text-[12px] text-muted">
                      Progress is saved in this browser only.
                    </span>
                  </div>
                  <Button
                    variant={complete ? 'secondary' : 'primary'}
                    onClick={() => markLessonComplete(item.id, !complete)}
                    aria-pressed={complete}
                    data-testid="lesson-complete-toggle"
                    className="shrink-0 self-start font-mono text-[11px] uppercase tracking-[0.08em] sm:self-auto"
                  >
                    {complete ? '✓ Completed · undo' : 'Mark lesson complete'}
                  </Button>
                </div>
              </section>

              {/* Previous / next */}
              <nav aria-label="Lesson navigation" className="mt-10 grid gap-3 border-t border-rule pt-8 sm:grid-cols-2">
                {previous ? (
                  <a
                    href={previous.path}
                    onClick={(e) => {
                      e.preventDefault();
                      go(previous.path);
                    }}
                    className="group flex flex-col gap-1 rounded-[8px] border border-rule bg-panel p-4 transition-colors hover:border-rule-strong"
                    data-testid="lesson-prev"
                  >
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                      ← Previous · {previous.track.title}
                    </span>
                    <span className="font-serif text-[18px] leading-snug text-ink-strong group-hover:underline">
                      {previous.lesson.title}
                    </span>
                  </a>
                ) : (
                  <a
                    href="/learn"
                    onClick={(e) => {
                      e.preventDefault();
                      go('/learn');
                    }}
                    className="group flex flex-col gap-1 rounded-[8px] border border-rule bg-panel p-4 transition-colors hover:border-rule-strong"
                    data-testid="lesson-prev"
                  >
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                      ← All tracks
                    </span>
                    <span className="font-serif text-[18px] leading-snug text-ink-strong group-hover:underline">
                      Back to all tracks
                    </span>
                  </a>
                )}
                {next ? (
                  <a
                    href={next.path}
                    onClick={(e) => {
                      e.preventDefault();
                      go(next.path);
                    }}
                    className="group flex flex-col gap-1 rounded-[8px] border border-rule bg-panel p-4 text-right transition-colors hover:border-rule-strong sm:col-start-2"
                    data-testid="lesson-next"
                  >
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                      Next · {next.track.title} →
                    </span>
                    <span className="font-serif text-[18px] leading-snug text-ink-strong group-hover:underline">
                      {next.lesson.title}
                    </span>
                  </a>
                ) : (
                  <a
                    href="/learn"
                    onClick={(e) => {
                      e.preventDefault();
                      go('/learn');
                    }}
                    className="flex flex-col gap-1 rounded-[8px] border border-rule-strong bg-panel p-4 text-right transition-colors hover:border-ink"
                    data-testid="lesson-next"
                  >
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                      End of the academy →
                    </span>
                    <span className="font-serif text-[18px] leading-snug text-ink-strong">
                      Back to all tracks
                    </span>
                  </a>
                )}
              </nav>
            </div>

            {/* Sticky table of contents */}
            <aside className="hidden lg:block" aria-label="On this page">
              <div className="sticky top-24 flex flex-col gap-6">
                <div>
                  <h2 className="m-0 mb-3 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
                    On this page
                  </h2>
                  <ul className="m-0 flex list-none flex-col gap-0.5 border-l border-rule p-0">
                    {lesson.sections.map((section) => {
                      const active = activeSection === section.id;
                      return (
                        <li key={section.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveSection(section.id);
                              scrollToSection(section.id);
                            }}
                            className={`-ml-px w-full border-l-2 py-1.5 pl-3 text-left font-sans text-[12.5px] leading-[18px] transition-colors cursor-pointer bg-transparent ${
                              active
                                ? 'border-ink-strong font-medium text-ink-strong'
                                : 'border-transparent text-muted hover:text-ink-strong'
                            }`}
                          >
                            {section.title}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="border-t border-rule pt-5">
                  <h2 className="m-0 mb-3 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
                    {track.title}
                  </h2>
                  <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
                    {track.lessons.map((trackLesson, index) => {
                      const id = `${track.id}/${trackLesson.slug}`;
                      const isCurrent = id === item.id;
                      const isDone = progress.completed.includes(id);
                      return (
                        <li key={trackLesson.slug}>
                          <a
                            href={`/learn/${id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              if (!isCurrent) go(`/learn/${id}`);
                            }}
                            aria-current={isCurrent ? 'page' : undefined}
                            className={`flex gap-2 font-sans text-[12px] leading-[17px] transition-colors ${
                              isCurrent ? 'text-ink-strong' : 'text-muted hover:text-ink-strong'
                            }`}
                          >
                            <span
                              className={`mt-px w-3.5 shrink-0 text-right font-mono text-[10px] ${
                                isDone ? 'text-finding' : 'text-faint'
                              }`}
                              aria-hidden="true"
                            >
                              {isDone ? '✓' : index + 1}
                            </span>
                            <span className={isCurrent ? 'font-medium' : undefined}>{trackLesson.title}</span>
                          </a>
                        </li>
                      );
                    })}
                  </ol>
                </div>

                <a
                  href="/learn"
                  onClick={(e) => {
                    e.preventDefault();
                    go('/learn');
                  }}
                  className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted transition-colors hover:text-ink-strong"
                >
                  ← All tracks
                </a>
              </div>
            </aside>
          </div>
        </div>
      </main>
    </div>
  );
}
