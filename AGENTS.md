# AGENTS.md

Instructions for coding agents working in this repository.

## Language

Write all of the project's natural language in English. This covers:

- comments in code, including doc comments
- commit messages, merge commits included
- GitHub issues and pull requests: titles, descriptions, and comments
- documentation (`README.md`, `docs/`, `packages/*/REQUIREMENTS.md`, `packages/*/docs/`, skills under `.claude/skills/`)
- test names, error and log messages, and text shown in the UI

This is about what goes into the repository and onto GitHub. Talk with the developer in whatever language they use.

Text that is Japanese on purpose stays as it is: test fixtures that check how non-ASCII text is handled, the Japanese sample content that `scripts/sample-repo.ts` writes, and `README.ja.md`, the Japanese translation of `README.md`. When you change `README.md`, change `README.ja.md` to match.

Some older open issues are still in Japanese. Anything new on GitHub is written in English.

## Where to read next

- [docs/README.md](docs/README.md): how the documentation is organized, the requirement ID rules, and what to write where (design docs, requirements, comments, commit messages, issues).
- [docs/principles.md](docs/principles.md): design and testing principles, which take precedence over other decisions.
- [docs/development.md](docs/development.md): how to develop Kaiko while reviewing the changes in Kaiko itself, run the tests, and run each part.
