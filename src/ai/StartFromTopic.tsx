/**
 * Shown on an empty canvas when AI is set up: type a topic and get a
 * starting map of ideas to choose from.
 */

import { useState } from 'react';

import { CloseIcon, SparkleIcon } from '../nodes';
import { Button } from '../ui/Button';
import { LearnLink } from '../ui/LearnLink';

export interface StartFromTopicProps {
  readonly onMapTopic: (topic: string) => void;
}

export function StartFromTopic({ onMapTopic }: StartFromTopicProps): JSX.Element {
  const [topic, setTopic] = useState('');
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return <></>;

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center p-4 pointer-events-none">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const clean = topic.trim();
          if (clean) onMapTopic(clean);
        }}
        className="relative pointer-events-auto w-[440px] max-w-full bg-panel/95 border border-rule rounded-[10px] p-5 flex flex-col gap-3"
        data-testid="ai-start-from-topic"
      >
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss start from a topic"
          title="Dismiss"
          className="absolute right-2.5 top-2.5 w-7 h-7 inline-flex items-center justify-center rounded-full border border-rule bg-panel/80 text-muted hover:text-ink-strong hover:bg-subtle transition-colors cursor-pointer"
          data-testid="ai-start-dismiss"
        >
          <CloseIcon className="w-3.5 h-3.5" />
        </button>
        <div className="flex flex-col gap-1 pr-7">
          <div className="flex items-center gap-2 text-accent">
            <SparkleIcon className="w-4 h-4" />
            <span className="font-sans text-[12px] font-medium">Start from a topic</span>
          </div>
          <p className="m-0 font-sans text-[14px] leading-[21px] text-ink-read">
            Name what you are researching and AI will suggest a first map of ideas. Keep the ones you want, or
            double-click the canvas to start by hand.
          </p>
        </div>
        <div className="flex gap-1.5">
          <input
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            maxLength={500}
            placeholder="e.g. Why do some cities have better public transport?"
            className="flex-1 min-w-0 h-9 px-2.5 rounded-[6px] border border-rule bg-paper text-[13px] text-ink-strong focus:outline-none focus:border-accent"
            aria-label="Research topic"
            data-testid="ai-start-input"
          />
          <Button type="submit" variant="cobalt" size="md" disabled={!topic.trim()} data-testid="ai-start-submit">
            Map it
          </Button>
        </div>
        <LearnLink testId="ai-start-learn">New to Root? See how it works</LearnLink>
      </form>
    </div>
  );
}
