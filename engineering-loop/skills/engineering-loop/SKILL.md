---
name: engineering-loop
description: Runs a repository-configured Maker to Checker engineering loop
---

Use this skill only in a repository containing `.omp/engineering-loop.json`.

1. Receive a normalized task JSON path from Orca or the user. Do not query GitHub.
2. Run `node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs init --repo . --task <task-json>`.
3. Give Maker the returned worktree, branch, task JSON and project instructions. Do not give Maker the run token.
4. Run `node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs candidate --repo . --token <token>` after Maker returns a commit SHA.
5. Give Checker the token and candidate SHA. Checker must call `loop_validate`, which writes a token-bound attestation only after deterministic PASS, and report stdout verbatim.
6. If the Checker verdict is PASS, run `node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs finalize --repo . --token <token>`.
7. Return the preserved branch and candidate SHA. Do not push, create PRs, or update issues.

On FAIL, a dirty candidate, protected-path change, or interruption: do not delete the worktree or branch. Report the run token and diagnostics path for explicit human cleanup or resume.
