# Loop Engineering Demo

A runnable demo of Addy Osmani's loop-engineering model, with my own changes/additions 😀 A system that discovers work from GitHub issues, isolates it in a worktree, delegates implementation and independent verification to separate agents, and acts through external tools. 

The maker and checker are explicit, sequential subagents – keeping them separate enforces independent validation.

## Prerequisites

- **Oh My Pi** (`omp`) – the agent harness (install: `npm install -g @ohmy-pi/cli`)
- **Node.js** >= 18, **npm**
- **Git** (worktree support)
- **GitHub personal access token** with `repo` and `issues` scopes (only for live mode)

## Run modes

### Demo mode (no GitHub credentials needed)

```
DEMO_MODE=true ./scripts/loop-demo.sh
```

Reads from `fixtures/demo-issues.json`. Writes all state and simulated PR/issue actions to `state/loop-state.md`. No network calls.

### Live mode (requires GitHub token)

```
GITHUB_PERSONAL_ACCESS_TOKEN=ghp_xxx ./scripts/loop-demo.sh
```

Discovers open issues with label `loop-demo`, processes one per run, creates a PR, and closes the issue.

## What happens in one loop cycle

1. **Discover** – finds the first open issue (label `loop-demo`) in `fixtures/demo-issues.json` (demo mode) or via GitHub API (live mode).
2. **Isolate** – creates a git worktree with a feature branch `fix/<issue-key>`.
3. **Delegate (maker)** – spawns a maker subagent that reads the issue, implements the fix in the worktree, runs `npm test` and `npm run build`.
4. **Verify (checker)** – spawns a checker subagent that runs `scripts/validate-fix.sh` – a deterministic script that checks tests, build, implementation correctness, and the issue's acceptance criterion.
5. **Act** – if validation passes: creates a PR and closes the issue (live) or records the simulated action (demo). If validation fails: records the failure reason and cleans up.

## Verification

### Automated pre-flight

```bash
cd demo-app && npm test    # must fail (expected -1 got 5)
cat .omp/mcp.json           # must contain github MCP entry
ls .omp/AGENTS.md .omp/agents/maker.md .omp/agents/checker.md .omp/skills/loop-demo/SKILL.md scripts/validate-fix.sh
```

### End-to-end (demo mode)

```bash
DEMO_MODE=true ./scripts/loop-demo.sh
less state/loop-state.md     # should show DEMO-1 under ## Completed
ls ../le-demo-2-wt-DEMO-1/   # should not exist (worktree cleaned up)
```

### End-to-end (live mode)

1. Create a GitHub issue in `epro/le-demo-2` titled "Fix add() returning subtraction result" with label `loop-demo`.
2. Run `GITHUB_PERSONAL_ACCESS_TOKEN=ghp_xxx ./scripts/loop-demo.sh`.
3. Check: the issue is closed, a PR exists from `fix/<issue-numbering>` to `main`.

## How to reset

```bash
rm -rf ../le-demo-2-wt-*
git branch -D fix/DEMO-1 2>/dev/null || true
git worktree prune
rm -f state/loop-state.md
```

```
.omp/
  AGENTS.md                           – project conventions for all agents
  mcp.json                            – MCP server: GitHub (issues + PRs)
  mcp.json.template                   – template for token injection
  agents/maker.md                     – maker subagent definition
  agents/checker.md                   – checker subagent definition
  skills/loop-demo/SKILL.md           – orchestrator logic + shared conventions
demo-app/
  src/calculator.ts                   – target: buggy add() [a - b instead of a + b]
  tests/calculator.test.ts            – failing test: add(2,3) === 5
  package.json, tsconfig.json, .gitignore, package-lock.json
scripts/
  loop-demo.sh                        – entry point (env, validation, omp launch)
  validate-fix.sh                     – deterministic validation program (PASS/FAIL)
fixtures/
  demo-issues.json                    – stub issues for DEMO_MODE=true
state/
  loop-state.md                       – orchestrator records progress here
```


## Architecture

The loop is orchestrator-driven: one agent (the orchestrator) runs the full cycle by spawning subagents for maker and checker. The maker and checker never see each other's work – they run as independent subagents with only the orchestrator between them.

```
Orchestrator → discover issue → create worktree
    ├─ spawn Maker (implements fix, runs tests)
    └─ wait
    ├─ spawn Checker (runs validation script independently)
    └─ wait
    ├─ PASS → create PR, close issue, update state
    └─ FAIL → record failure, remove branch, update state
```

The `scripts/validate-fix.sh` script is the single source of truth for validation rules. The checker never invents rules – it runs the script and reports the output verbatim.
