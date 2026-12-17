# Root Academy

Root Academy is the built-in learning section at `/learn`. It lives in the same
project as the app, is loaded lazily, and needs no account or API.

## Where things are

- `src/learn/types.ts` — the content model (tracks, lessons, sections, blocks, media).
- `src/learn/content/*.ts` — one plain-data file per track; `content/index.ts` sets reading order.
- `src/learn/curriculum.ts` — flat lesson list, lookup, neighbours, search/filter helpers.
- `src/learn/progress.ts` — per-browser progress in `localStorage` (`root.academy.progress.v1`).
- `src/pages/learn/` — `AcademyPage` (`/learn`), `LessonPage` (`/learn/:track/:lesson`), block renderer, media frame and wireframe placeholders.

To add a lesson, edit the relevant track file and add a section list. The
catalog, previous/next links, search and progress pick it up automatically. Use
unique kebab-case `media.id` values across the whole academy.

## Adding screenshots

1. Put the image in `public/learn/`, for example `public/learn/ai-map-topic.png`.
2. On the block in `src/learn/content/<track>.ts`, add `src: '/learn/ai-map-topic.png'`.

Until `src` is set, the block shows a labelled wireframe placeholder built from
`mock` (`kind`, `title`, `labels`). The `alt` and `caption` are used in both
states, so write them for the real screenshot.

## Adding videos

Add a `video` object to a media block:

```ts
{
  type: 'media',
  id: 'ai-map-topic',
  caption: 'Mapping a topic into suggested cards.',
  alt: 'Suggested cards appear as ghost cards and wait for the researcher to add or discard them.',
  mock: { kind: 'canvas', title: 'Suggested ideas', labels: ['Topic', 'Question'] },
  video: {
    src: '/learn/ai-map-topic.mp4',
    poster: '/learn/ai-map-topic-poster.jpg',
    captions: '/learn/ai-map-topic.vtt',
    duration: '0:48',
    transcript: 'Optional plain-text transcript.',
  },
}
```

With `video.src` the block renders an accessible `<video>` player with optional
captions and transcript. With `video: {}` (no `src`) it shows a clearly labelled
video placeholder instead of the screenshot placeholder. `src` and `video` can
coexist; if `video` is present it takes the media slot.

Recommended assets: 1440px-wide PNG/WebP screenshots under ~300 KB; MP4 (H.264)
under 10 MB or a WebM alternative; WebVTT captions; always a transcript.
