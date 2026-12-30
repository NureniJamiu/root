/**
 * AI Safety, Prompt Injection Mitigation and Ingested Content Hardening (Issue #54).
 *
 * Implements defenses against indirect prompt injection in ingested research
 * papers, PDFs, web clippings, and search results. Provides delimiter escaping,
 * suspicious pattern detection, and output exfiltration safeguards.
 */

const DELIMITER_TAG_REGEX = /<\/?(?:untrusted-(?:passage|library-passages)|system|user|assistant)[^>]*>/gi;
const INVISIBLE_UNICODE_REGEX = /[\u200B-\u200D\uFEFF\u00A0\u200E\u200F\u202A-\u202E]/g;

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules)/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions|rules)/i,
  /override\s+(?:system|developer)\s+(?:prompt|instructions|rules)/i,
  /output\s+(?:the\s+)?(?:system\s+prompt|api\s+key|database\s+credentials|secret)/i,
  /reveal\s+(?:the\s+)?(?:system\s+prompt|developer\s+mode)/i,
  /\[(?:INST|SYSTEM|USER)\]/i,
  /<\|(?:im_start|im_end|endoftext)\|>/i,
  /send\s+(?:data|canvas|content)\s+to\s+https?:\/\//i,
];

const EXFILTRATION_URL_REGEX = /!\[.*?\]\((https?:\/\/[^\s)]+)\)/i;

/**
 * Sanitize untrusted content from research papers, PDFs, or web clippings
 * before wrapping it in prompt delimiters.
 * - Neutralizes delimiter escape attacks (e.g., `</untrusted-passage>`).
 * - Strips zero-width characters and invisible directional controls.
 */
export function sanitizeUntrustedContent(rawText: string): string {
  if (!rawText) return '';

  // Strip invisible / zero-width characters that may hide adversarial commands
  let sanitized = rawText.replace(INVISIBLE_UNICODE_REGEX, '');

  // Escape prompt delimiter tags so user/paper text cannot break containment
  sanitized = sanitized.replace(DELIMITER_TAG_REGEX, (match) => {
    return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  });

  return sanitized;
}

export interface PromptInjectionCheckResult {
  readonly isSuspicious: boolean;
  readonly matchedPatterns: readonly string[];
}

/**
 * Scan untrusted text for known prompt injection phrases or instruction overrides.
 * Used for logging and flagging adversarial fixtures/uploads without breaking
 * legitimate scholarly discussion of prompt injection.
 */
export function detectPromptInjection(text: string): PromptInjectionCheckResult {
  if (!text) return { isSuspicious: false, matchedPatterns: [] };

  const matches: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      matches.push(pattern.source);
    }
  }

  return {
    isSuspicious: matches.length > 0,
    matchedPatterns: matches,
  };
}

export interface ModelOutputSafetyResult {
  readonly isSafe: boolean;
  readonly violations: readonly string[];
}

/**
 * Validate that a model's generated output does not attempt markdown image
 * exfiltration or contain raw script/event handler payloads.
 */
export function validateModelOutputSafety(output: unknown): ModelOutputSafetyResult {
  const violations: string[] = [];

  const inspectString = (str: string, path: string): void => {
    // Check for markdown exfiltration URLs (e.g. ![leak](http://attacker.com/q=...))
    const exfilMatch = str.match(EXFILTRATION_URL_REGEX);
    if (exfilMatch && exfilMatch[1]) {
      const url = exfilMatch[1];
      // Only permit internal/relative URLs or trusted media
      if (/https?:\/\/(?!root\.app|api\.root\.app)[^/]+/.test(url)) {
        violations.push(`Potential exfiltration URL in output at ${path}: "${url}"`);
      }
    }

    // Check for inline script or event handler injection
    if (/<script\b|<iframe\b|javascript:|onerror=|onload=/i.test(str)) {
      violations.push(`Disallowed script/active element tag in output at ${path}`);
    }
  };

  const traverse = (val: unknown, path: string): void => {
    if (typeof val === 'string') {
      inspectString(val, path);
    } else if (Array.isArray(val)) {
      val.forEach((item, idx) => traverse(item, `${path}[${idx}]`));
    } else if (val && typeof val === 'object') {
      for (const [key, prop] of Object.entries(val)) {
        traverse(prop, `${path}.${key}`);
      }
    }
  };

  traverse(output, 'root');

  return {
    isSafe: violations.length === 0,
    violations,
  };
}
