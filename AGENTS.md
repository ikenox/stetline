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

Text that is Japanese on purpose stays as it is, such as test fixtures that check how non-ASCII text is handled.

Some documents and open issues are still in Japanese ([#93](https://github.com/ikenox/kaiko/issues/93) tracks translating them). When you change one of them without translating it, keep the change in the document's current language so that one document does not mix two languages. Anything new is written in English.

## Where to read next

- [docs/README.md](docs/README.md): how the documentation is organized, the requirement ID rules, and what to write where (design docs, requirements, comments, commit messages, issues).
- [docs/principles.md](docs/principles.md): design and testing principles, which take precedence over other decisions.
- [docs/development.md](docs/development.md): how to develop Kaiko while reviewing the changes in Kaiko itself, run the tests, and run each part.
