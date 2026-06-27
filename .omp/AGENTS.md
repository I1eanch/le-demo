# Loop Engineering Demo — Project Conventions

These conventions apply to every agent (maker, checker, orchestrator) in the loop.

## Project root
`demo-app/` (relative to the repo root).

## Package manager
`npm`. All package operations use `npm install`, `npm test`, `npm run build`.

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

## State file location
`state/loop-state.md` — the orchestrator reads and writes the loop's progress.

## Validation script
`scripts/validate-fix.sh` — the checker runs this to determine PASS/FAIL. It tests:
1. `npm test` passes
2. `npm run build` passes
3. The acceptance criterion from the issue is satisfied

## Maker requirements
Before reporting completion, the maker MUST run both:
- `npm test` (with `--run`)
- `npm run build`

Report the results of both commands verbatim.

## Checker rules
The checker MUST NOT invent rules beyond those in `scripts/validate-fix.sh`. Run the script and report its output verbatim.
