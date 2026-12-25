# Stetline documentation

Stetline is a review app that runs locally, for working through a diff a little at a time by marking it reviewed line by line ([vision.md](vision.md)).

This directory describes the overall design and the reasons for it. It also holds the development steps ([development.md](development.md)).

## Goals

- Let a diff be worked through a little at a time by marking it reviewed **by block (a group of lines separated by blank lines), hunk or file**, and when the diff is updated, send **only the lines that changed** back to unreviewed. Whether something is reviewed is kept per line.
- What is reviewed: **a branch's changes, a commit range or uncommitted changes** (such as the changes an agent wrote in a session) in a local git repository.
- Comment on lines of the diff, **feed the comments back to the agent's session** right away, and follow each one as a thread, together with the agent's replies, until it is resolved.
- The outlook beyond this is in [vision.md](vision.md). The requirements (each package's `REQUIREMENTS.md`) describe only what is being built now.

## Layout

| Where                              | What                                                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [vision.md](vision.md)             | The outlook: how we want to widen the entry points, the diff sources and the comment destinations                                              |
| [principles.md](principles.md)     | Design and testing principles. They take precedence over every decision                                                                        |
| [glossary.md](glossary.md)         | Terms                                                                                                                                          |
| [architecture.md](architecture.md) | The big picture and the constraints that make it work                                                                                          |
| [development.md](development.md)   | Development steps: how to develop Stetline while reviewing it in Stetline, and how to run the tests and each part                              |
| [release.md](release.md)           | How Stetline is distributed on npm, and the release steps                                                                                      |
| `packages/<name>/REQUIREMENTS.md`  | That component's requirements                                                                                                                  |
| `packages/<name>/docs/`            | That component's theory that cannot be read from the code (today only lineage's [line-identity.md](../packages/lineage/docs/line-identity.md)) |

## ID rules

Only requirements get IDs. A requirement describes only results that its users (people, and agents that use Stetline) can see. The mechanisms that bring them about (exchanges between components, timing settings and so on) are not requirements: they live in the code, and the reasons behind decisions go in commits and PRs.

- The format is `REQ-<component>-<uppercase English words joined by hyphens that say what it means>`. Example: `REQ-WEB-CLICK`.
- The component part is decided by the package whose requirements it is written in.
- A requirement that holds only when several components are combined belongs to the component responsible for making it hold. There is no place that collects requirements for the whole.
- A requirement is written on a line that starts with `- **REQ-...**:`, or in the first column of a table.
- Once given, an ID does not change. It does not depend on the order or numbering of sections.
- When a requirement is dropped, its ID is not reused.
- A test puts the IDs it verifies at the start of its name. Example: `test('REQ-WEB-CLICK: toggles a line on click and a range on shift-click', ...)`. How tests are divided up is in the [testing principles](principles.md#testing-principles).
- When one test verifies several requirements, list them separated by a comma and a space, as in `test('REQ-GIT-RENAME, REQ-APP-UPDATE-RENAME: ...')`.
- A requirement that is not implemented yet has ` (unimplemented)` right after its ID (`- **REQ-WEB-LAYOUT** (unimplemented): ...`, or `| REQ-WEB-LAYOUT (unimplemented) |` in a table), and a `test.todo('REQ-...: ...')` in `acceptance-test/` of the package that will implement it (`claude plugin test`, which runs claude-plugin's tests, has no `test.todo`, so the `test.todo` for claude-plugin's requirements goes in `packages/cli/acceptance-test/`). This is so that reading the requirements alone shows what is not done yet. Remove the mark once it is implemented.
- `pnpm check` checks that requirements and tests match (`scripts/check-requirements.ts`). It fails on a requirement with no requirement test in `acceptance-test/`, a requirement with only `test.todo` but without the ` (unimplemented)` mark, a requirement that has a requirement test but still carries the mark, a test that refers to an ID not in the requirements (including tests of requirements that were removed), an ID defined twice, and an ID whose component does not match where it is written. Requirements of a package that has no `package.json` yet may have no tests.

## Writing rules

Information goes in different places depending on its nature.

| Where                               | What to write                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Design documents                    | Only what cannot be read from the current code and tests: the big picture (the roles of the components and how they relate), constraints that still hold and their reasons ("It must be X, because Y"), and the theory that correctness rests on |
| Requirements                        | Results that the users (people, and agents that use Stetline) can see ("when …, … happens"). Verified by tests. Do not write the mechanisms that bring them about (exchanges between components, how something waits, timing settings and so on) |
| Code comments                       | Only reasons and warnings that still hold and that the code cannot express                                                                                                                                                                       |
| Commit messages and PR descriptions | The reasons for decisions, and the alternatives that were considered and not taken. Make them complete on their own, so they can be read without following links                                                                                 |
| GitHub issues                       | Remaining work (undecided matters, things decided not to be handled now, work to do later)                                                                                                                                                       |

- **Do not use names whose scope is vague, such as "core".** Write the package's name (`lineage`, `application` and so on) or what is concretely meant.
- **Do not write implementation approaches in requirements.** Where data is read from and up to where, the steps of processing, where something is computed, and the libraries or algorithms used are not requirements. Before writing, check whether the statement would disappear if the implementation changed while the results users see stayed the same; if it would, leave it out of the requirements. For example, "color according to the context of the whole file" is a requirement, and "parse the file from the start and apply the result to each line by line number" is an implementation approach. The reasons for an implementation approach go in code comments when they still hold, and the history of the decision goes in commit messages and PR descriptions.
- **Do not write in design documents what can be learned from the code.** Commands and options, storage keys, lists of files or directories, the steps of a function, the direction of dependencies and the like are defined by the code, the lint rules and `package.json`; copying them into documents always drifts and means managing them twice.
- **Documents and comments describe only the current state.** When a decision changes, rewrite them on the spot.
- **Do not write history or alternatives not taken.** What was tried in the past, what was dropped, how the design differs from before, and "chose Y instead of X" go neither in documents nor in code comments. They record a moment in time; left in commit messages and PR descriptions, they can be traced from `git log` and `git blame`, and they never go stale and become false.
- **Do not add an explanatory comment just because a reviewer pointed something out.** If something is said to be hard to understand, fix the names or structure of the code first. If the reasons for a decision are asked about, answer in the commit message or the PR description.
- **Write the reasons for decisions in commit messages too.** PRs are merged with merge commits, so a PR's description does not stay in git's history. Each commit's message does.
- Designs and plans made before implementing go in issues and PRs, and are done with once implemented. What was decided or handled is reflected in the documents as its result, and the issue is closed.
