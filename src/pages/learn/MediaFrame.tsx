import type { MediaBlock, TrackColor } from '../../learn/types';

import { MockPreview } from './MockPreview';

/**
 * Renders a lesson media block. With no real asset it shows a clearly labelled
 * wireframe placeholder; fill `src` (screenshot) or `video` (video or video
 * placeholder) in the content file and the same block switches to real media.
 */
export function MediaFrame({
  block,
  tone,
}: {
  readonly block: MediaBlock;
  readonly tone: TrackColor;
}): JSX.Element {
  const hasScreenshot = typeof block.src === 'string' && block.src.trim().length > 0;
  const hasVideo = block.video !== undefined;
  const videoSrc = block.video?.src?.trim();
  const hasVideoSource = typeof videoSrc === 'string' && videoSrc.length > 0;

  return (
    <figure className="my-6 m-0 flex flex-col gap-2" data-testid={`media-${block.id}`}>
      {hasVideo ? (
        hasVideoSource ? (
          <video
            controls
            preload="metadata"
            poster={block.video?.poster}
            className="w-full rounded-[8px] border border-rule bg-panel"
            aria-label={block.alt}
          >
            <source src={videoSrc} />
            {block.video?.captions && (
              <track kind="captions" src={block.video.captions} srcLang="en" label="English" default />
            )}
            Your browser does not support embedded video.{' '}
            <a href={videoSrc} className="underline">
              Download the video
            </a>
            .
          </video>
        ) : (
          <div
            role="img"
            aria-label={`Video placeholder: ${block.alt}`}
            className="flex min-h-[200px] flex-col items-center justify-center gap-3 rounded-[8px] border border-dashed border-rule-strong bg-panel-2 p-6 text-center"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-rule-strong bg-panel text-ink-strong">
              <svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true">
                <path d="M1 1.5v13l12-6.5-12-6.5Z" fill="currentColor" />
              </svg>
            </span>
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
              Video placeholder{block.video?.duration ? ` · ${block.video.duration}` : ''}
            </span>
            <span className="max-w-md font-serif text-[15px] leading-[1.5] text-ink-read">{block.caption}</span>
            {block.video?.transcript && (
              <details className="mt-1 max-w-lg text-left">
                <summary className="cursor-pointer font-sans text-[12px] text-muted hover:text-ink-strong">
                  Read the transcript
                </summary>
                <p className="mt-2 mb-0 whitespace-pre-line font-sans text-[12.5px] leading-[19px] text-ink-read">
                  {block.video.transcript}
                </p>
              </details>
            )}
          </div>
        )
      ) : hasScreenshot ? (
        <img
          src={block.src}
          alt={block.alt}
          loading="lazy"
          decoding="async"
          className="w-full rounded-[8px] border border-rule bg-panel"
        />
      ) : (
        <div role="img" aria-label={`Screenshot placeholder: ${block.alt}`}>
          <MockPreview spec={block.mock} label="Screenshot placeholder" tone={tone} />
        </div>
      )}

      <figcaption className="flex flex-col gap-1">
        <span className="font-sans text-[12.5px] leading-[19px] text-ink-read">{block.caption}</span>
        {hasVideo && hasVideoSource && block.video?.transcript && (
          <details>
            <summary className="cursor-pointer font-sans text-[12px] text-muted hover:text-ink-strong">
              Read the transcript
            </summary>
            <p className="mt-1.5 mb-0 whitespace-pre-line font-sans text-[12.5px] leading-[19px] text-ink-read">
              {block.video.transcript}
            </p>
          </details>
        )}
        <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint">
          {hasVideo
            ? hasVideoSource
              ? 'Video'
              : 'Video placeholder'
            : hasScreenshot
              ? 'Screenshot'
              : 'Illustrative wireframe · replace with a real screenshot'}
        </span>
      </figcaption>
    </figure>
  );
}
