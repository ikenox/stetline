# git requirements

Makes a local git repository the source of a review. For the ID rules, see [docs/README.md](../../docs/README.md).

- **REQ-GIT-DIFF**: The diff is the one computed by the local git. It is not affected by the user's git configuration (prefixes, colors, external tools, rename detection, and so on). The displayed diff and the diff used to determine the identity of lines are computed with the same settings.
- **REQ-GIT-RENAME**: A moved or renamed file is shown as a move, as git detected it, not as the deletion and addition of the whole file. Only the lines that changed are changed lines.
- **REQ-GIT-ATTRIBUTES**: File attributes (`linguist-generated` and so on) are read from the `.gitattributes` in the tree of that state (a commit or a snapshot of the working tree), not from the working tree's `.gitattributes`. `.gitattributes` in subdirectories also take effect, by the same rules as in git.
- **REQ-GIT-MAINLINE**: The mainline (the default base) is the git config `stetline.mainline` if set, and otherwise the remote's default branch (`refs/remotes/origin/HEAD`). If neither exists, it does not guess, and fails with an error that shows how to set it. When the name in `stetline.mainline` matches more than one ref, it also does not guess, and fails with an error.
- **REQ-GIT-UNTRACKED**: The state of a working tree includes untracked files too (those not ignored by `.gitignore`).
- **REQ-GIT-TRACKED-IGNORED**: The state of a working tree includes the files that HEAD has even when `.gitignore` matches them, as git keeps tracking them. A file committed to an ignored path is therefore never left out of a branch's changes.
- **REQ-GIT-READ-ONLY**: It does not change the user's index, branches, tags, or working tree. The only things written to the repository are refs under `refs/stetline/` that keep states of the working tree, and a temporary index (`.git/stetline-index`).
- **REQ-GIT-NO-REPOSITORY-CODE**: The git commands Stetline runs never run a program that the repository or its contents choose: no hooks, no file system monitor (`core.fsmonitor`), and no bare repository found by looking up from a directory. A directory in a working tree shaped like a bare repository is therefore not taken for a repository, and showing it is an error.
