import type { AssessmentSeverity } from '../data';

/**
 * Plain-language names for the three-way review classification. Kept in one
 * place so the checks panel, research review, AI gap check and Markdown export
 * always describe findings the same way.
 */
export const ASSESSMENT_SEVERITY_LABELS: Record<AssessmentSeverity, string> = {
  error: 'Missing or broken',
  weakness: 'Worth strengthening',
  'needs-human-judgment': 'For you to decide',
};
