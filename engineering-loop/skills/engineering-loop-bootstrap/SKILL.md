---
name: engineering-loop-bootstrap
description: Safely creates and baseline-checks a project adapter for Engineering Loop
---

# Engineering Loop Bootstrap

Use this skill once when a Git repository does not yet contain `.omp/engineering-loop.json`.

1. Confirm the repository is the intended clean Git worktree. Bootstrap refuses a dirty worktree before writing anything.
2. Determine the intended Git remote and PR base branch. Prefer `refs/remotes/<remote>/HEAD`; if it is unavailable, require an explicit `--base-branch`. Do not infer a feature/workspace branch as the PR base.
3. Run:
   ```bash
   node ~/.omp/agent/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs --repo . --base-branch <base-branch>
   ```
4. Let the CLI auto-detect exactly one supported project type: Flutter, Node.js, Python, or Rust.
5. If detection is ambiguous, stop and ask the user which explicit `--type` to use. Do not guess.
6. If an existing generated file conflicts, stop and report it. Use `--force` only after explicit user approval; the CLI creates timestamped backups first.
7. Report every created, unchanged, or backed-up path and the captured baseline prepare/validation result.
8. Confirm that the generated adapter uses `finalAction: pull-request`, the intended remote, and the intended base branch. Use `--report-only` only for an explicitly offline/demo adapter.
9. Stop after bootstrap. Do not run `/skill:engineering-loop` in the same task, commit, push, create a PR, or update an issue.

Options:

- `--type flutter|node|python|rust` selects a type explicitly.
- `--base-branch <branch>` sets the base branch for automatically created PRs.
- `--remote <name>` sets the Git remote used for publication; the default is `origin`.
- `--report-only` disables publication for an explicitly offline/demo adapter.
- `--no-baseline` creates the adapter without executing its checks.
- `--dry-run` reports the planned changes without writing files or running checks.
- `--force` backs up and replaces conflicting generated files.

The generated adapter and validation policy must receive human review and be committed through a separate bootstrap branch/PR before any issue uses `/skill:engineering-loop`.
