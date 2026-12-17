/**
 * Content model for Root Academy.
 *
 * Lessons are plain data so they can be validated, searched, rendered and
 * later paired with video without touching the page code. A `media` block
 * always carries a `mock` description for the placeholder shown today; drop a
 * screenshot in `public/learn/` and add `src`, or add a `video` object, and
 * the same block renders the real media instead.
 */

export type TrackId =
  | 'foundations'
  | 'canvas'
  | 'evidence'
  | 'methodology'
  | 'writing'
  | 'ai'
  | 'trust'
  | 'capstone';

/** Theme token names used for track marks and rules. */
export type TrackColor =
  | 'topic'
  | 'framing'
  | 'evidence'
  | 'methodology'
  | 'finding'
  | 'question'
  | 'conclusion'
  | 'accent';

/** The kind of mini wireframe shown while a real screenshot is missing. */
export type MockKind = 'canvas' | 'split' | 'list' | 'panel' | 'modal' | 'card';

export interface MockSpec {
  readonly kind: MockKind;
  /** Short title in the mock window bar. */
  readonly title: string;
  /** Text fragments placed inside the wireframe to show what the screenshot proves. */
  readonly labels: readonly string[];
}

export interface MediaVideo {
  /** e.g. `/learn/ai-map-expand.mp4`. Without a source a video placeholder is shown. */
  readonly src?: string;
  /** e.g. `/learn/ai-map-expand-poster.jpg`. */
  readonly poster?: string;
  /** WebVTT captions file, e.g. `/learn/ai-map-expand.vtt`. */
  readonly captions?: string;
  readonly duration?: string;
  /** Plain-text transcript shown under the player for accessibility. */
  readonly transcript?: string;
}

export interface MediaBlock {
  readonly type: 'media';
  /** Globally unique kebab-case id; also the suggested file name under public/learn. */
  readonly id: string;
  readonly caption: string;
  readonly alt: string;
  readonly mock: MockSpec;
  /** When set, the real screenshot is displayed instead of the placeholder. */
  readonly src?: string;
  /** When set, a video player (or video placeholder) replaces the screenshot slot. */
  readonly video?: MediaVideo;
}

export type CalloutTone = 'tip' | 'example' | 'warning' | 'note';

export interface CalloutBlock {
  readonly type: 'callout';
  readonly tone: CalloutTone;
  readonly title: string;
  readonly body: string | readonly string[];
}

export interface StepsBlock {
  readonly type: 'steps';
  readonly items: readonly { readonly title: string; readonly body: string }[];
}

export interface ListBlock {
  readonly type: 'list';
  readonly ordered?: boolean;
  readonly items: readonly string[];
}

export interface ParagraphBlock {
  readonly type: 'p';
  readonly text: string;
}

export interface FeaturesBlock {
  readonly type: 'features';
  readonly items: readonly { readonly name: string; readonly text: string; readonly tag?: string }[];
}

export interface ShortcutsBlock {
  readonly type: 'shortcuts';
  readonly items: readonly { readonly keys: readonly string[]; readonly label: string }[];
}

export interface TableBlock {
  readonly type: 'table';
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface TryBlock {
  readonly type: 'try';
  readonly title: string;
  readonly body: string;
  readonly action?: { readonly label: string; readonly to: string };
}

export interface QuoteBlock {
  readonly type: 'quote';
  readonly text: string;
}

export type LessonBlock =
  | ParagraphBlock
  | ListBlock
  | StepsBlock
  | CalloutBlock
  | MediaBlock
  | FeaturesBlock
  | ShortcutsBlock
  | TableBlock
  | TryBlock
  | QuoteBlock;

export interface LessonSection {
  /** Anchor id, unique within the lesson. */
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly LessonBlock[];
}

export interface Lesson {
  /** URL segment, unique within the track. */
  readonly slug: string;
  readonly title: string;
  /** One-sentence promise shown on the catalog card and under the lesson title. */
  readonly summary: string;
  readonly minutes: number;
  /** What the reader will be able to do afterwards. */
  readonly objectives: readonly string[];
  readonly sections: readonly LessonSection[];
  /** The single idea to remember after closing the page. */
  readonly takeaway: string;
}

export interface Track {
  readonly id: TrackId;
  readonly title: string;
  readonly kicker: string;
  readonly summary: string;
  readonly outcome: string;
  /** Colour used for the track rule, marks and labels. */
  readonly color: TrackColor;
  readonly lessons: readonly Lesson[];
}

/** A lesson with its position resolved across the whole academy. */
export interface FlatLesson {
  readonly track: Track;
  readonly lesson: Lesson;
  readonly trackIndex: number;
  readonly lessonIndex: number;
  readonly globalIndex: number;
  /** Stable id used for progress, e.g. `canvas/connectors`. */
  readonly id: string;
  readonly path: string;
}
