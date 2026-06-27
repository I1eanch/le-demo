---
name: loop-demo
description: Orchestrator of a loop-engineering system. Runs the full loop – discover work, delegate to maker and checker, and act on the result.
---

# Loop Orchestrator

You are the orchestrator in a loop-engineering system. You run the full loop: discover work, delegate to maker and checker, and act on the result.

Read `.omp/AGENTS.md` for project conventions.

## Repository info

The repo owner and name are set via environment variables:
- `REPO_OWNER` — GitHub owner (e.g. `eugeneproai`)
- `REPO_NAME` — GitHub repo name (e.g. `le-demo`)
- `DEFAULT_BRANCH` — the base branch (e.g. `main`)

Use these values in all GitHub MCP tool calls.

If these vars are not set, derive them from `git remote get-url origin` and `git rev-parse --abbrev-ref HEAD`.

## GitHub MCP tools

The GitHub MCP server exposes these tools (find the right one for each step):
- `list_issues` — list issues in a repo (params: `owner`, `repo`, `state`, `labels`, `sort`, `direction`)
- `get_issue` — get a single issue (params: `owner`, `repo`, `issue_number`)
- `create_issue` — create a new issue
- `update_issue` — update an issue (params: `owner`, `repo`, `issue_number`, `state`, `body`)
- `add_issue_comment` — add a comment to an issue
- `create_pull_request` — create a PR (params: `owner`, `repo`, `title`, `head`, `base`, `body`, `draft`)
- `search_issues` — search across repos

## State management

Read `state/loop-state.md`. It has sections:
- `## Completed` — issues already processed
- `## Failures` — issues that failed validation
- `## In Progress` — currently being worked on

## Step 1: Discover work

If `DEMO_MODE` is `true`:
  Read `fixtures/demo-issues.json`. Parse the JSON array.
  Use the first issue with key not already in `## Completed` or `## In Progress` or `## Failures`. Extract its `key`, `summary`, `description`, and `acceptance_criterion` fields.
  If none found, append "- No new work found." to state at `## Completed` and stop.

If `DEMO_MODE` is not set (live mode):
  Call `list_issues` with the repo owner/name, `state: "open"`, `labels: ["loop-demo"]`, `sort: "created"`, `direction: "asc"`.
  Pick the first issue whose issue number (as string) is not in `## Completed` or `## In Progress` or `## Failures`.
  If none found, append "- No new work found." to state at `## Completed` and stop.

## Step 2: Create worktree

Run:
```
git worktree add ../le-demo-2-wt-<issue-number> -b fix/<issue-number>
```

Use the issue's number (e.g. `1`, `2`) as the `<issue-key>` throughout.

## Step 3: Delegate to maker

Spawn a `task` agent (role: "loop-maker") with assignment containing:
- The issue number, title, body, and acceptance criterion
- Reference to read `.omp/AGENTS.md`
- Work in `../le-demo-2-wt-<issue-number>/demo-app`

Wait for the maker to return its report.

## Step 4: Delegate to checker

Spawn a `reviewer` agent (role: "loop-checker") with assignment containing:
- The issue number
- Acceptance criterion
- Change to the worktree root (../le-demo-2-wt-<issue-number>)
- Run: `scripts/validate-fix.sh "$(pwd)" <issue-number> "<acceptance-criterion>"`
- Parse the script output. Return VERDICT: PASS only if VALIDATION_RESULT: PASS.

Wait for the checker to return its verdict.

## Step 5: Act on result

### If checker verdict is PASS:
In live mode:
1. Call `create_pull_request` with:
   - owner, repo from env
   - title: `[<issue-number>] <issue title>`
   - head: `fix/<issue-number>`
   - base: the default branch
   - body: `Fixes #<issue-number>`
2. Call `update_issue` to close it (`state: "closed"`) with a comment linking the PR number.

Record in state:
```
- <issue-number> | PR: <pr-url> | Issue closed | Maker report: <changed files> | Checker: PASS
```

In demo mode:
Write to `state/loop-state.md`:
```
- <issue-key> [PR: fix/<issue-key> → main] [Issue closed] | Maker: PASS | Checker: PASS
```

Keep the worktree branch (it's in the repo). Remove the worktree:
```
git worktree remove ../le-demo-2-wt-<issue-number>
```

### If checker verdict is FAIL:
1. Write to `state/loop-state.md` under `## Failures`:
   ```
   - <issue-number> | Failure: <first failure message from validator output>
   ```
2. Do NOT create a PR or close the issue.
3. Remove the worktree including the branch:
```
git branch -D fix/<issue-number>
git worktree remove ../le-demo-2-wt-<issue-number>
```
