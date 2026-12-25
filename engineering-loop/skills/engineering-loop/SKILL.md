---
name: engineering-loop
description: Runs a repository-configured Maker to Checker engineering loop
---

Before receiving or executing a task, check for `.omp/engineering-loop.json`. If it is missing, stop and tell the user to run `/skill:engineering-loop-bootstrap`. Do not create an adapter implicitly and do not continue the issue in the same run.

1. Receive a normalized task JSON path from Orca or the user. Do not discover, create, update, or close GitHub issues. GitHub authentication and PR publication are handled only by `loopctl`; it never directly mutates an issue.
2. Run `node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs init --repo . --task <task-json>`.
3. Give Maker the returned worktree, branch, task JSON and project instructions. Do not give Maker the run token.
4. Run `node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs candidate --repo . --token <token>` after Maker returns a commit SHA.
5. Give Checker the token and candidate SHA. Checker must call `loop_validate`, which writes a token-bound attestation only after deterministic PASS, and report stdout verbatim.
6. If the Checker verdict is PASS, run `node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs finalize --repo . --token <token>`.
7. Return the finalizer's branch, candidate SHA, and `pullRequest.url`/number when configured. Only `finalize` may publish; never merge a PR or create, update, or close an issue. A task's `sourceIssue.closeOnMerge` adds the only `Closes #N` directive to its GitHub PR, so GitHub closes the issue only after a human merges that PR; reject task bodies that carry their own GitHub auto-close directive.

On FAIL, a dirty candidate, protected-path change, publication failure, or interruption: do not delete the worktree or branch. Report the run token and diagnostics path for explicit human cleanup or resume. A repeated `finalize` must reuse the exact remote SHA and matching open PR; never force-push or create a duplicate intentionally.
