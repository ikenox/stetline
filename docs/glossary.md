# Glossary

| Term                         | Meaning                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changed line                 | An added line (`+`) or a removed line (`-`) in a diff. Only these are checked                                                                                                |
| Context line                 | An unchanged line (` `)                                                                                                                                                      |
| Hunk                         | A unit of a diff that starts with `@@ -a,b +c,d @@`                                                                                                                          |
| Displayed diff               | The diff shown in the pane: the difference between the old-side state O and the new-side state T                                                                             |
| State                        | A commit, or a snapshot of the working tree. A vertex of the tracking graph                                                                                                  |
| base                         | The commit the displayed diff is taken against. Named when the review is opened; the mainline when omitted                                                                   |
| target                       | What is reviewed: a working tree (uncommitted changes included) or a branch (local or remote-tracking, up to its tip commit). The current working tree when omitted          |
| Workspace                    | The unit that keeps a target's attachments (comments and so on) apart: a branch (the full name of its ref), or, for a working tree on a detached HEAD, that working tree     |
| mainline                     | The default base: the git config `kaiko.mainline`, or `refs/remotes/origin/HEAD` when it is not set                                                                          |
| Target commits               | The target's commits made after it forked from base (`merge-base(base, H)..H`, where H is HEAD for a working tree and the tip for a branch)                                  |
| Base-side nodes              | The parents of the target commits that are not among them, and O. They are reachable from base                                                                               |
| Snapshot                     | The contents of the working tree at some moment, made into a git tree object (the snapshot in [line-identity.md](../packages/lineage/docs/line-identity.md))                 |
| Tracking graph               | The graph whose vertices are states and whose edges are the diffs from parent to child (the tracking graph in [line-identity.md](../packages/lineage/docs/line-identity.md)) |
| Birth of a line              | The state where a line first appears in the tracking graph, with its path and line number there. It is the identity of the line itself                                       |
| Review key                   | The key the checked state is stored under: `(sign, birth of the line)` (the review key in [line-identity.md](../packages/lineage/docs/line-identity.md))                     |
| Untrackable line             | A line whose birth cannot be determined. It cannot be checked (REQ-APP-UNTRACKABLE)                                                                                          |
| First parent / second parent | The parents of a merge commit. The first is the tip of the branch the merge was run on; the second is the tip of the branch merged in                                        |
