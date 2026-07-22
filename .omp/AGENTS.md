# Loop Engineering Demo — Project Conventions

These conventions apply to every agent (maker, checker, orchestrator) in the loop.

## Project root
`demo-app/` (relative to the repo root).

## Package manager

`npm`. Dependency installation uses `npm ci`; tests use `npm test`; typechecking uses `npm run build`.

## Test command
```bash
cd demo-app && npm test
```
Uses Vitest. Always run with `npm test -- --run` for a single run.

## Lint/typecheck command
```bash
cd demo-app && npm run build
```
Runs `tsc --noEmit`.

## Branch naming
`fix/<issue-number>` — e.g. `fix/1` for GitHub issue #1.

## PR title format
`[<issue-number>] <issue title>` — e.g. `[1] Fix add() returning subtraction result`.

## Runtime state
`.omp/runtime/engineering-loop/` holds per-run task, trusted scripts, evidence and diagnostics.

## Validation script
`scripts/loop-validate.sh` is extracted from the base commit and executed only through `loop_validate`. It tests:
1. `npm test` passes
2. `npm run build` passes
3. The acceptance criterion from the task JSON is satisfied

## Maker requirements
Before reporting completion, the maker MUST run both:
- `npm test -- --run`
- `npm run build`

The maker MUST commit the completed change and report its SHA, changed paths and command output.

## Checker rules
The checker MUST call `loop_validate` with the supplied run token and report its output verbatim. The Checker MUST NOT invent rules, edit files or use a shell.
