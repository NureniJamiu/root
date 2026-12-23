#!/usr/bin/env node
/**
 * Enforce Conventional Commits for pull request titles.
 *
 * Usage: node scripts/check-pr-title.mjs "<title>" (or PR_TITLE env var).
 * Matches the existing repository style: type(optional-scope)!?: summary.
 */
const ALLOWED_TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
];

const title = (process.argv[2] ?? process.env.PR_TITLE ?? '').trim();
const pattern = new RegExp(
  `^(${ALLOWED_TYPES.join('|')})(\\([a-z0-9][a-z0-9._/-]*\\))?!?: \\S.+$`,
);

if (!title) {
  console.error('PR title is empty. Use a Conventional Commit title, e.g. "feat: add tracked changes".');
  process.exit(1);
}

if (title.length > 120) {
  console.error(`PR title is too long (${title.length} chars, max 120).`);
  process.exit(1);
}

if (!pattern.test(title)) {
  console.error(
    `Invalid PR title: "${title}"\n` +
      `Expected: <type>(<optional scope>): <summary>\n` +
      `Allowed types: ${ALLOWED_TYPES.join(', ')}\n` +
      'Example: feat(editor): add tracked changes and document version history',
  );
  process.exit(1);
}

console.log(`PR title is valid: ${title}`);
