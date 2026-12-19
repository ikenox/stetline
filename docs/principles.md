# Principles

## Design principles

> **Take only solutions that are essential, theoretical and absolute given the nature of git, and never anything ad hoc.**

This is the top principle, and it takes precedence over every other design decision. When considering a new feature or an exceptional case, judge it against this principle first. Concretely:

- Ad hoc means guesses, heuristics, special handling only when something fails, priorities of our own invention, and the like. None of these go in.
- git stores only snapshots; "the identity of a line" is defined only by a diff. So the identity of a line is decided **only by the positions a diff maps to each other**, never by guessing from a line's content.
- The diffs used are **the diffs git itself computes**, so that they match what is being reviewed.
- Situations that cannot be handled are **explicitly out of scope**, not rescued by guessing. A line that is out of scope is shown as "untrackable"; a line nobody has looked at must never look reviewed.

The constraints derived from this principle are in [architecture.md](architecture.md) and [packages/lineage/docs/line-identity.md](../packages/lineage/docs/line-identity.md).

## Structure principles

- **Structure follows meaning (what something is derived from) and essential differences in runtime environment and dependencies.** Constraints of where it is distributed to or the host (it cannot be built, a package name cannot be resolved, and so on) are absorbed in the distribution steps (bundling and so on), not brought into the structure.
- **Do not postpone a boundary with "split it when we need to".** If there is a boundary, decide by the fact that it exists, not by what it costs today.
- **When a premise changes, question every decision that rests on it again.** Do not just add a new decision on top.

## Testing principles

- **Every requirement has a requirement test.** Each requirement (`REQ-`) has one or more tests that verify it. Requirement tests live in `acceptance-test/` at the root of a package, and use that package and other packages only through their public entry point (the package name), so that they verify the requirement at the boundary of the component that owns it, or from outside it.
  - A component's requirements (`REQ-APP-`, `REQ-GIT-` and so on) are verified by tests that use the component from outside. For example, application's requirements are verified by tests that combine application's use cases with a real git (`packages/git/acceptance-test`).
  - A requirement that holds only when several components are combined is verified by a test that runs the whole combination from the entry point of the component that owns the requirement. For example, REQ-MCP-SESSION-BINDING is verified by connecting two clients to the MCP server.
- **A requirement with many patterns may have only its main cases as requirement tests.** Unit tests cover the remaining patterns. Even then, every pattern of the requirement must be verified by one or the other.
- **Unit tests cover public functions exhaustively.** Unit tests live in `src/`, next to the code they test. For every function a module exports, they cover the normal cases, the boundary values and the error cases. The rules and invariants in [line-identity.md](../packages/lineage/docs/line-identity.md) are all verified by unit tests too.
- A test's name includes the IDs it verifies (the ID rules in [docs/README.md](README.md)).
