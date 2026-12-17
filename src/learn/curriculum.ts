/**
 * Read-only views over the academy curriculum: flat lesson order, lookup by
 * route, neighbours for previous/next, progress counts and catalog search.
 */
import { ACADEMY_TRACKS } from './content';
import type { LearnProgress } from './progress';
import type { FlatLesson, Lesson, Track, TrackId } from './types';

export const LEARN_TRACKS: readonly Track[] = ACADEMY_TRACKS;

export const FLAT_LESSONS: readonly FlatLesson[] = (() => {
  const flat: FlatLesson[] = [];
  LEARN_TRACKS.forEach((track, trackIndex) => {
    track.lessons.forEach((lesson, lessonIndex) => {
      const id = `${track.id}/${lesson.slug}`;
      flat.push({
        track,
        lesson,
        trackIndex,
        lessonIndex,
        globalIndex: flat.length,
        id,
        path: `/learn/${id}`,
      });
    });
  });
  return flat;
})();

const BY_ID = new Map(FLAT_LESSONS.map((item) => [item.id, item]));

export const LESSON_COUNT = FLAT_LESSONS.length;

export function lessonId(trackId: string, slug: string): string {
  return `${trackId}/${slug}`;
}

export function lessonPath(trackId: string, slug: string): string {
  return `/learn/${trackId}/${slug}`;
}

export function getTrack(trackId: string): Track | undefined {
  return LEARN_TRACKS.find((track) => track.id === trackId);
}

export function findFlatLesson(trackId: string, slug: string): FlatLesson | undefined {
  return BY_ID.get(lessonId(trackId, slug));
}

export function findFlatLessonById(id: string | null | undefined): FlatLesson | undefined {
  if (!id) return undefined;
  return BY_ID.get(id);
}

/** Parse a `/learn/<track>/<lesson>` route, returning undefined for anything else. */
export function parseLearnPath(pathname: string): { trackId: string; slug: string } | undefined {
  const clean = pathname.split('?')[0]!.split('#')[0]!.replace(/\/+$/, '');
  const match = /^\/learn\/([^/]+)\/([^/]+)$/.exec(clean);
  if (!match) return undefined;
  return { trackId: decodeURIComponent(match[1]!), slug: decodeURIComponent(match[2]!) };
}

export function lessonNeighbours(item: FlatLesson): {
  readonly previous: FlatLesson | undefined;
  readonly next: FlatLesson | undefined;
} {
  return {
    previous: FLAT_LESSONS[item.globalIndex - 1],
    next: FLAT_LESSONS[item.globalIndex + 1],
  };
}

export function trackForLessonId(id: string): Track | undefined {
  return BY_ID.get(id)?.track;
}

export function countTrackCompleted(progress: LearnProgress, track: Track): number {
  return track.lessons.filter((lesson) => progress.completed.includes(`${track.id}/${lesson.slug}`)).length;
}

export function totalCompleted(progress: LearnProgress): number {
  return FLAT_LESSONS.filter((item) => progress.completed.includes(item.id)).length;
}

export function lessonCompleted(progress: LearnProgress, item: FlatLesson): boolean {
  return progress.completed.includes(item.id);
}

/** The lesson the reader should open next: last visited, else first unfinished, else first. */
export function continueLesson(progress: LearnProgress): FlatLesson {
  const last = findFlatLessonById(progress.lastLessonId);
  if (last) {
    if (!lessonCompleted(progress, last)) return last;
    const next = FLAT_LESSONS[last.globalIndex + 1];
    if (next && !lessonCompleted(progress, next)) return next;
  }
  return FLAT_LESSONS.find((item) => !lessonCompleted(progress, item)) ?? FLAT_LESSONS[0]!;
}

function lessonText(lesson: Lesson): string {
  return [
    lesson.title,
    lesson.summary,
    ...lesson.objectives,
    ...lesson.sections.map((section) => section.title),
  ]
    .join(' ')
    .toLowerCase();
}

export interface CatalogFilter {
  readonly query: string;
  readonly trackId: TrackId | 'all';
}

/** Filter the catalog by track and a simple text query (title, summary, objectives, section titles). */
export function filterCatalog({ query, trackId }: CatalogFilter): readonly Track[] {
  const needle = query.trim().toLowerCase();
  return LEARN_TRACKS.flatMap((track) => {
    if (trackId !== 'all' && track.id !== trackId) return [];
    if (!needle) return [track];
    const trackMatches = `${track.title} ${track.kicker} ${track.summary}`.toLowerCase().includes(needle);
    const lessons = trackMatches
      ? track.lessons
      : track.lessons.filter((lesson) => lessonText(lesson).includes(needle));
    return lessons.length > 0 ? [{ ...track, lessons }] : [];
  });
}
