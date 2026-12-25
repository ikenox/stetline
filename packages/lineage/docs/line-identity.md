# Line identity and review keys

The theory of line identity. The rules written here are verified by the tests of this package's public functions. The promises visible to users are written in [packages/application/REQUIREMENTS.md](../../application/REQUIREMENTS.md). Terms are in [docs/glossary.md](../../../docs/glossary.md).

This theory is derived from the [design principles](../../../docs/principles.md).

## Review key

- **Review key**: A review key is as follows.

  ```
  review key        = (sign, birth of the line)
  birth of the line = (ID of the state it was born in, path there, line number there)
  state ID          = the commit SHA for a commit; for a snapshot, given by the "State ID" rule
  ```

  - What is reviewed for a `+` line is "that line exists in T", and for a `-` line "that line does not exist in T". Both are determined uniquely by the birth of the line.
  - The sign is included to tell the "addition" of a line and its "removal" in a later change apart as separate things to review (a commit range display can show both).
  - The key does not include the line's content, its adjacent lines, the displayed range, or the state where it was removed.
  - When a line that was once removed is later added back with the same content, it is a new line in the diff, so it has a different birth.

## Tracking graph

O and T of the displayed diff are determined for each kind of target by the requirements (REQ-APP-TARGET-*, [packages/application/REQUIREMENTS.md](../../application/REQUIREMENTS.md)).

- **Vertices**: The vertices are as follows.
  - **Target commits**: All commits of the current branch made after it forked from the mainline (`merge-base(mainline, HEAD)..HEAD`). Every display (uncommitted changes, branch changes, commit range) uses the same graph.
  - **Base-side nodes**: The parents of the target commits that are not among them (the fork point, and tips of the mainline brought in by merges), and O of the displayed diff.
  - **Snapshots**: Those observed under the "Observed moments only" rule.
- **Edges**: The edges are as follows.
  - **Commit edges**: For each parent P of each commit C, `diff(P, C)`. The order of the parents is kept.
  - **Base-side edges**: The base-side nodes ordered by ancestry, and `diff(ancestor, descendant)` between adjacent nodes.
  - **Snapshot edges**: The "Parents" in the snapshot section.
  - **Observed-to-commit edges**: See the section of the same name.
- **Precondition**: The base-side nodes line up in a single chain by ancestry (a total order). This always holds unless the mainline's history has been rewritten. For a target that does not meet it, the whole target is untrackable ("Untrackable lines").

## Snapshots (states of the working tree)

A state of the working tree has no identifier in git, and git records no history of intermediate states. So they are handled as follows.

- **Creation**: Run `git add -A` into a temporary index file (`GIT_INDEX_FILE`), then `git write-tree` to make a tree object. The user's index, branches and working tree are not touched.
- **State ID**: The state ID is `(SHA of the tree, commit SHA of HEAD at observation)`. The SHA of the tree is determined by the contents, so the same contents give the same value, and it never changes. HEAD is included because the same contents with a different parent sit at a different place in the tracking graph.
- **Observed moments only**: A snapshot becomes a vertex only **when the Web UI displays (recomputes) the local diff**. The review state is relative, "what I confirmed against the state I saw", so only observed states become vertices. The display is recomputed when the user refreshes and when a Claude turn ends.
  - Just as git knows only the states at the moments they were committed, this tool knows only the states at the moments they were observed for review. It does not guess from times or timing.
- **Parents**: The parents of a snapshot S are the following two, in this parent order.
  1. The commit of HEAD at observation (the same position as the parent when committing in git)
  2. The snapshot observed just before S on the same HEAD (if any). "Just before" is decided by the order of observations this tool recorded.
     - When the same state is observed again later (A, B, A), it has the same ID, so it stays one vertex. Its parent is decided by what came just before it **when it was first observed**. Taking the one just before a later observation as the parent would make A and B each other's parent, and the tracking graph would have a cycle. What came just before the first observation is a state observed earlier than it, so there is no cycle.
- **No duplicates**: When the contents are the same as the previous snapshot, the ID is the same, so no new vertex is made.
- **Retention**: A snapshot's tree object is kept reachable by the ref `refs/stetline/snapshots/<ID>`, so that git gc does not remove it. After the retention period (REQ-APP-RETENTION), the ref is deleted. The user's branches and tags are not touched.

## Observed-to-commit edges

- **Observed-to-commit edge**: When a commit C has parent P, and there is a snapshot S that is "the last observed of the snapshots whose HEAD at observation was P", `diff(S, C)` is added as an extra parent edge of C, **after C's own parent edges**.
  - With this, the lines that do not correspond to P (the lines added in C) but correspond to S at the time of review inherit their birth from S. If they were not changed after the review, their checks stay as they are.
  - This edge exists only on the machine that recorded the snapshot.
  - The diff is computed with the local git, so the edge is added only when commit C is in the local repository.

## Assigning births (the git blame rule applied forward)

The vertices of the tracking graph are processed in an order where ancestors come first (topological order).

- **Root**: All lines of the oldest base-side node (the root) are born at the root.
- **Inheritance**: For each line of every other vertex X, the edges into X are looked at **in parent order**, and the line inherits the birth of the parent's line from the first edge whose diff maps it to a line of the parent (that is, where it is unchanged).
- **New birth**: A line that no edge maps is born at X.

The "in parent order, inherit from the first parent that corresponds" of "Inheritance" is exactly the rule `git blame` uses to attribute the origin of lines to parents in a merge commit. The priority is not decided on our own; it follows git's definition. Snapshot edges and observed-to-commit edges are processed by this same rule.

- **Computed from hunks alone**: The contents of files are not needed; it is computed only from the line numbers of the hunks (unchanged runs are treated as "inherit the parent's run as it is").

## Looking up the review key from a line on screen

- **`+` line**: A `+` line looks up the birth of the line in T at the line's new-side line number.
- **`-` line**: A `-` line looks up the birth of the line in O at the line's old-side line number.

Both are determined **only by a reference to a position by line number**, with no matching of contents. O and T are both vertices of the tracking graph, so even when O moves because base was merged, the position reference stays correct.

## Merge commits, and mismatches with the displayed diff

The "Inheritance" rule applies to merge commits as it is, so there is no special handling.

- Lines from the branch inherit their birth from the first parent, and lines brought in from the mainline from the second parent.
- Lines written to resolve a conflict are born in the merge commit, and base-side lines removed to resolve a conflict appear as `-` lines.

Composed diffs do not always agree (`diff(O, T)` and the composition of diffs through intermediate states can map lines differently). This is a property of diffs and cannot be avoided.

- **The displayed diff is authoritative**: Which lines are `+`/`-` is taken from the displayed diff, and review keys are looked up from the tracking graph by the position references of `+` and `-` lines. The two are defined independently, so no contradiction arises.

## Out of scope and invariants

- **Untrackable lines**: In the following cases, the affected lines are "untrackable" and cannot be checked (erring on the safe side). They are not rescued by guessing.
  - A target that does not meet the precondition of the tracking graph (the whole target).
  - Files for which the diff of a needed edge cannot be obtained, such as when git's output exceeded a limit and was truncated.
  - Binary files (they have no lines).
- **Content invariant**: When a diff shows the content of a line, it must match the content of the line in the displayed diff. This is an invariant for detecting bugs; if the design is correct it never fails. When it fails, the logic does not rescue it: the line is treated as untrackable, and the failure is recorded as an error.

## Constraints that make it hold

- **Line identity is decided only by the positional mapping of diffs.** It is not decided by the content of lines. Deciding by content would mix up lines with the same content, and lines nobody looked at would appear reviewed. git has only snapshots, and line identity is only determined by taking a diff.
- **The tracking graph sits on the history itself, as identified by commit SHAs.** Mapping the old and new versions of rewritten history would need guessing, so a rewritten range is treated as new lines.
- **The review key of a `-` line does not include the state where it was removed.** What is reviewed for a `-` line is the fact that "a line that was in O is not in T", which is determined uniquely by the birth of the line alone. Including the state where it was removed would change the key every time the path of the removal changes, for example through a merge of base.
- **For the working tree, only the observed moments become vertices.** The SHA of a tree object is determined by its contents and never changes, so it can be treated as a vertex with the same properties as a commit. The review state is relative, "what was confirmed against the state that was seen", and knowing only the observed moments involves no guessing.
- **The displayed diff and the edge diffs are computed with the same diff settings.** With different settings, the displayed lines and the tracked lines would no longer line up.
