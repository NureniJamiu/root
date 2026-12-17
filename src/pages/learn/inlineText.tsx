import type { ReactNode } from 'react';

/**
 * Renders the tiny inline markup used in lesson copy: **bold**, *italic* and
 * `code`. Everything else is plain text, so no HTML is ever injected.
 */
const TOKEN = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > lastIndex) out.push(text.slice(lastIndex, index));
    const token = match[0];
    if (token.startsWith('**')) {
      out.push(
        <strong key={key++} className="font-semibold text-ink-strong">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`')) {
      out.push(
        <code
          key={key++}
          className="rounded-[4px] border border-rule bg-sunken px-1 py-0.5 font-mono text-[0.86em] text-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      out.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = index + token.length;
  }
  if (lastIndex < text.length) out.push(text.slice(lastIndex));
  return out;
}
