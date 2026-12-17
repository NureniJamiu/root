/**
 * Reading progress for Root Academy, kept in this browser.
 *
 * The academy is public, so progress cannot depend on an account. A small
 * localStorage record holds completed lesson ids and the last lesson opened.
 * The hook subscribes to local writes and to storage events from other tabs.
 */
import { useEffect, useState } from 'react';

const STORAGE_KEY = 'root.academy.progress.v1';

export interface LearnProgress {
  readonly completed: readonly string[];
  readonly lastLessonId: string | null;
}

const EMPTY: LearnProgress = { completed: [], lastLessonId: null };

let cached: LearnProgress | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function readRaw(): LearnProgress {
  if (cached) return cached;
  if (typeof window === 'undefined') return EMPTY;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cached = EMPTY;
      return cached;
    }
    const parsed = JSON.parse(raw) as { completed?: unknown; lastLessonId?: unknown };
    const completed = Array.isArray(parsed.completed)
      ? Array.from(new Set(parsed.completed.filter((id): id is string => typeof id === 'string')))
      : [];
    const lastLessonId = typeof parsed.lastLessonId === 'string' ? parsed.lastLessonId : null;
    cached = { completed, lastLessonId };
    return cached;
  } catch {
    cached = EMPTY;
    return cached;
  }
}

function write(next: LearnProgress): void {
  cached = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    /* Progress is helpful, not essential; a full or blocked store is fine. */
  }
  emit();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    cached = null;
    emit();
  });
}

export function readLearnProgress(): LearnProgress {
  return readRaw();
}

export function isLessonComplete(progress: LearnProgress, lessonId: string): boolean {
  return progress.completed.includes(lessonId);
}

export function markLessonComplete(lessonId: string, complete: boolean): void {
  const current = readRaw();
  const has = current.completed.includes(lessonId);
  if (complete === has) return;
  const completed = complete
    ? [...current.completed, lessonId]
    : current.completed.filter((id) => id !== lessonId);
  write({ completed, lastLessonId: current.lastLessonId });
}

export function recordLastLesson(lessonId: string): void {
  const current = readRaw();
  if (current.lastLessonId === lessonId) return;
  write({ completed: current.completed, lastLessonId: lessonId });
}

export function resetLearnProgress(): void {
  write(EMPTY);
}

export function useLearnProgress(): LearnProgress {
  const [progress, setProgress] = useState<LearnProgress>(() => readRaw());

  useEffect(() => {
    const update = (): void => setProgress(readRaw());
    update();
    listeners.add(update);
    window.addEventListener('storage', update);
    return () => {
      listeners.delete(update);
      window.removeEventListener('storage', update);
    };
  }, []);

  return progress;
}
