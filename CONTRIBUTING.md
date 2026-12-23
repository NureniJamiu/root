# Contributing

## Commit and pull request titles

Use [Conventional Commits](https://www.conventionalcommits.org/) for every commit message and pull request title:

```
<type>(<optional scope>): <summary>
```

Allowed types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` and `revert`. A `!` before the colon marks a breaking change, for example `feat(editor)!: change document structure`.

PR titles are checked automatically by CI (`scripts/check-pr-title.mjs`). Examples:

- `feat: add tracked changes, comment resolution, and document version history`
- `fix(auth): reject expired invitation tokens`
- `docs: clarify local database migrations`
