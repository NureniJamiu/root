import type { ReactNode } from 'react';

/** Form helpers shared by the signed-in account pages. */

export const FIELD_CLASS =
  'w-full h-9 px-3 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink-strong placeholder:text-faint focus:outline-none focus:border-accent';

export const LABEL_CLASS = 'block font-sans text-[12px] font-medium text-muted mb-1.5';

export interface Status {
  readonly kind: 'ok' | 'error';
  readonly text: string;
}

export function messageFrom(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

export function StatusLine({
  status,
  testId,
}: {
  readonly status: Status | null;
  readonly testId: string;
}): JSX.Element | null {
  if (!status) return null;
  return (
    <p
      className={`m-0 font-sans text-[12.5px] ${status.kind === 'ok' ? 'text-accent' : 'text-question'}`}
      role={status.kind === 'error' ? 'alert' : 'status'}
      data-testid={testId}
    >
      {status.text}
    </p>
  );
}

export function SectionCard({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <section className="rounded-[8px] border border-rule bg-panel p-5 flex flex-col gap-4">
      <div>
        <h2 className="m-0 font-sans text-[14px] font-medium text-ink-strong">{title}</h2>
        {description && <p className="m-0 mt-1 font-sans text-[12.5px] leading-[18px] text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}
