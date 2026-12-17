/**
 * A small, reusable link to Root Academy.
 *
 * The academy is served from this app at `/learn`. Set `VITE_LEARN_URL` (for
 * example to a separate learning site) to point every empty-state hint
 * somewhere else without touching the components.
 */
import type { ReactNode } from 'react';

const configuredLearnUrl = import.meta.env.VITE_LEARN_URL;

/** Base URL for learning content. */
export const LEARNING_URL = (
  typeof configuredLearnUrl === 'string' && configuredLearnUrl.trim()
    ? configuredLearnUrl.trim()
    : '/learn'
).replace(/\/+$/, '');

export interface LearnLinkProps {
  readonly children: ReactNode;
  readonly className?: string;
  readonly testId?: string;
}

export function LearnLink({ children, className = '', testId }: LearnLinkProps): JSX.Element {
  return (
    <a
      href={LEARNING_URL}
      className={`inline-flex items-center gap-1 font-sans text-[12px] leading-[18px] text-accent hover:text-accent-strong hover:underline cursor-pointer pointer-events-auto ${className}`}
      data-testid={testId}
    >
      <span>{children}</span>
      <span aria-hidden="true">→</span>
    </a>
  );
}
