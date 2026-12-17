import { beforeEach, describe, expect, it } from 'vitest';

import {
  FLAT_LESSONS,
  LEARN_TRACKS,
  LESSON_COUNT,
  continueLesson,
  countTrackCompleted,
  filterCatalog,
  findFlatLesson,
  lessonNeighbours,
  parseLearnPath,
  totalCompleted,
} from '../curriculum';
import {
  markLessonComplete,
  readLearnProgress,
  recordLastLesson,
  resetLearnProgress,
} from '../progress';
import type { MediaBlock } from '../types';

beforeEach(() => {
  resetLearnProgress();
});

describe('academy curriculum', () => {
  it('has the eight planned tracks in reading order with unique ids', () => {
    expect(LEARN_TRACKS.map((track) => track.id)).toEqual([
      'foundations',
      'canvas',
      'evidence',
      'methodology',
      'writing',
      'ai',
      'trust',
      'capstone',
    ]);
    expect(new Set(LEARN_TRACKS.map((track) => track.id)).size).toBe(LEARN_TRACKS.length);
    expect(LESSON_COUNT).toBe(29);
  });

  it('gives every track and lesson the content the pages depend on', () => {
    const lessonIds = new Set<string>();
    const mediaIds = new Set<string>();
    for (const track of LEARN_TRACKS) {
      expect(track.title.length).toBeGreaterThan(0);
      expect(track.kicker.length).toBeGreaterThan(0);
      expect(track.summary.length).toBeGreaterThan(0);
      expect(track.outcome.length).toBeGreaterThan(0);
      expect(track.lessons.length).toBeGreaterThanOrEqual(3);
      for (const lesson of track.lessons) {
        const id = `${track.id}/${lesson.slug}`;
        expect(lessonIds.has(id)).toBe(false);
        lessonIds.add(id);
        expect(lesson.title.length).toBeGreaterThan(0);
        expect(lesson.summary.length).toBeGreaterThan(0);
        expect(lesson.minutes).toBeGreaterThan(0);
        expect(lesson.objectives.length).toBeGreaterThan(0);
        expect(lesson.sections.length).toBeGreaterThan(0);
        expect(lesson.takeaway.length).toBeGreaterThan(0);
        const sectionIds = new Set<string>();
        for (const section of lesson.sections) {
          expect(section.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
          expect(sectionIds.has(section.id)).toBe(false);
          sectionIds.add(section.id);
          expect(section.title.length).toBeGreaterThan(0);
          expect(section.blocks.length).toBeGreaterThan(0);
          for (const block of section.blocks) {
            if (block.type !== 'media') continue;
            const media = block as MediaBlock;
            expect(mediaIds.has(media.id)).toBe(false);
            mediaIds.add(media.id);
            expect(media.caption.length).toBeGreaterThan(0);
            expect(media.alt.length).toBeGreaterThan(0);
            expect(media.mock.title.length).toBeGreaterThan(0);
            expect(media.mock.labels.length).toBeGreaterThan(0);
          }
        }
      }
    }
    expect(FLAT_LESSONS).toHaveLength(LESSON_COUNT);
    expect(FLAT_LESSONS[0]?.path).toBe('/learn/foundations/how-root-works');
  });

  it('parses lesson paths and finds lessons and neighbours', () => {
    expect(parseLearnPath('/learn/canvas/connectors')).toEqual({ trackId: 'canvas', slug: 'connectors' });
    expect(parseLearnPath('/learn/canvas/connectors/')).toEqual({ trackId: 'canvas', slug: 'connectors' });
    expect(parseLearnPath('/learn/canvas/connectors?x=1#top')).toEqual({
      trackId: 'canvas',
      slug: 'connectors',
    });
    expect(parseLearnPath('/learn/canvas')).toBeUndefined();
    expect(parseLearnPath('/learn')).toBeUndefined();
    expect(parseLearnPath('/about')).toBeUndefined();

    const item = findFlatLesson('canvas', 'connectors');
    expect(item).toBeDefined();
    expect(findFlatLesson('canvas', 'missing')).toBeUndefined();
    const { previous, next } = lessonNeighbours(item!);
    expect(previous?.lesson.slug).toBe('idea-cards');
    expect(next?.lesson.slug).toBe('arrange-and-focus');
    expect(lessonNeighbours(FLAT_LESSONS[0]!).previous).toBeUndefined();
    expect(lessonNeighbours(FLAT_LESSONS[FLAT_LESSONS.length - 1]!).next).toBeUndefined();
  });

  it('filters the catalog by search text and track', () => {
    const all = filterCatalog({ query: '', trackId: 'all' });
    expect(all).toHaveLength(LEARN_TRACKS.length);

    const trackOnly = filterCatalog({ query: '', trackId: 'ai' });
    expect(trackOnly.map((track) => track.id)).toEqual(['ai']);
    expect(trackOnly[0]?.lessons).toHaveLength(3);

    const citations = filterCatalog({ query: 'citations', trackId: 'all' });
    expect(citations.length).toBeGreaterThan(0);
    expect(citations.flatMap((track) => track.lessons.map((lesson) => lesson.slug))).toContain(
      'editor-and-citations',
    );

    expect(filterCatalog({ query: 'zzzz-no-match', trackId: 'all' })).toEqual([]);
  });
});

describe('academy progress', () => {
  it('tracks completion, counts and continue target in localStorage', () => {
    const first = FLAT_LESSONS[0]!;
    expect(continueLesson(readLearnProgress())).toBe(first);

    recordLastLesson(first.id);
    expect(readLearnProgress().lastLessonId).toBe(first.id);
    expect(continueLesson(readLearnProgress())).toBe(first);

    markLessonComplete(first.id, true);
    expect(readLearnProgress().completed).toContain(first.id);
    expect(totalCompleted(readLearnProgress())).toBe(1);
    expect(countTrackCompleted(readLearnProgress(), first.track)).toBe(1);
    expect(continueLesson(readLearnProgress())).toBe(FLAT_LESSONS[1]);

    // Visiting a finished lesson resumes at the next unfinished one.
    recordLastLesson(first.id);
    expect(continueLesson(readLearnProgress())).toBe(FLAT_LESSONS[1]);

    markLessonComplete(first.id, false);
    expect(totalCompleted(readLearnProgress())).toBe(0);

    resetLearnProgress();
    expect(readLearnProgress()).toEqual({ completed: [], lastLessonId: null });
  });
});
