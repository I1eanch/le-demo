import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const cli = resolve('engineering-loop/skills/engineering-loop/bin/loopctl.mjs');

function command(cwd, program, args, options = {}) {
  return spawnSync(program, args, { cwd, encoding: 'utf8', ...options });
}

function loop(cwd, ...args) {
  return command(cwd, 'node', [cli, ...args]);
}

function loopWithEnv(cwd, env, ...args) {
  return command(cwd, 'node', [cli, ...args], { env: { ...process.env, ...env } });
}

function requireSuccess(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

function createRepo({ prepare = 'exit 0' } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'engineering-loop-'));
  mkdirSync(join(repo, '.omp'), { recursive: true });
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'app'));
  writeFileSync(join(repo, '.gitignore'), '.omp/runtime/\n');
  writeFileSync(join(repo, '.omp', 'engineering-loop.json'), `${JSON.stringify({
    schemaVersion: 1,
    projectRoot: '.',
    branchPrefix: 'fix/',
    prepare: 'scripts/prepare.sh',
    validate: 'scripts/validate.sh',
    protectedPaths: ['.omp/engineering-loop.json', 'scripts/prepare.sh', 'scripts/validate.sh'],
    finalAction: 'report',
  }, null, 2)}\n`);
  writeFileSync(join(repo, 'scripts', 'prepare.sh'), `#!/usr/bin/env bash\nset -euo pipefail\n${prepare}\n`);
  writeFileSync(join(repo, 'scripts', 'validate.sh'), '#!/usr/bin/env bash\nset -euo pipefail\n[ "$(cat "$1/app/value.txt")" = fixed ]\necho "VALIDATION_RESULT: PASS"\n');
  writeFileSync(join(repo, 'app', 'value.txt'), 'broken\n');
  requireSuccess(command(repo, 'git', ['init', '-q']));
  requireSuccess(command(repo, 'git', ['config', 'user.email', 'loop@example.test']));
  requireSuccess(command(repo, 'git', ['config', 'user.name', 'Loop Test']));
  requireSuccess(command(repo, 'git', ['add', '.']));
  requireSuccess(command(repo, 'git', ['commit', '-qm', 'fixture']));
  return repo;
}

function writeTask(repo, id, sourceIssue, sourceUrl = 'fixture://task') {
  const task = join(repo, `${id}.json`);
  writeFileSync(task, `${JSON.stringify({
    id,
    title: 'Fix fixture',
    body: 'Change the value.',
    acceptanceCriteria: ['fixed'],
    sourceUrl,
    ...(sourceIssue === undefined ? {} : { sourceIssue }),
    allowedPaths: ['app/value.txt'],
  }, null, 2)}\n`);
  return task;
}

function initRun(repo, id) {
  const result = requireSuccess(loop(repo, 'init', '--repo', repo, '--task', writeTask(repo, id)));
  return JSON.parse(result.stdout);
}

function commitCandidate(run) {
  writeFileSync(join(run.worktree, 'app', 'value.txt'), 'fixed\n');
  requireSuccess(command(run.worktree, 'git', ['add', 'app/value.txt']));
  requireSuccess(command(run.worktree, 'git', ['commit', '-qm', 'fix fixture']));
  return requireSuccess(command(run.worktree, 'git', ['rev-parse', 'HEAD'])).stdout.trim();
}

function writeAttestation(repo, token, candidateCommit) {
  const runDir = join(repo, '.omp', 'runtime', 'engineering-loop', token);
  const evidenceText = readFileSync(join(runDir, 'evidence.json'), 'utf8');
  const evidenceHash = createHash('sha256').update(evidenceText).digest('hex');
  writeFileSync(join(runDir, 'attestation.json'), `${JSON.stringify({ verdict: 'PASS', candidateCommit, evidenceHash })}\n`);
}

function cleanup(repo) {
  if (existsSync(join(repo, '.git'))) {
    const listed = command(repo, 'git', ['worktree', 'list', '--porcelain']);
    for (const line of listed.stdout.split('\n')) {
      if (!line.startsWith('worktree ')) continue;
      const worktree = line.slice('worktree '.length);
      if (worktree !== repo) command(repo, 'git', ['worktree', 'remove', '--force', worktree]);
    }
  }
  rmSync(repo, { recursive: true, force: true });
}

function commitConfig(repo, config) {
  writeFileSync(join(repo, '.omp', 'engineering-loop.json'), `${JSON.stringify(config, null, 2)}\n`);
  requireSuccess(command(repo, 'git', ['add', '.omp/engineering-loop.json']));
  requireSuccess(command(repo, 'git', ['commit', '-qm', 'configure publication']));
}

function createPublicationRepo() {
  const repo = createRepo();
  const bare = mkdtempSync(join(tmpdir(), 'engineering-loop-remote-'));
  requireSuccess(command(repo, 'git', ['branch', '-M', 'main']));
  requireSuccess(command(repo, 'git', ['init', '--bare', '-q', bare]));
  requireSuccess(command(repo, 'git', ['config', `url.${bare}.insteadOf`, 'git@github.com:acme/demo.git']));
  requireSuccess(command(repo, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/demo.git']));
  const config = JSON.parse(readFileSync(join(repo, '.omp', 'engineering-loop.json'), 'utf8'));
  config.finalAction = 'pull-request';
  config.pullRequest = { provider: 'github', remote: 'origin', baseBranch: 'main' };
  commitConfig(repo, config);
  requireSuccess(command(repo, 'git', ['push', '-q', 'origin', 'HEAD:refs/heads/main']));
  return { repo, bare };
}

function createFakeGh(repo) {
  const bin = join(repo, 'fake-bin');
  mkdirSync(bin);
  const gh = join(bin, 'gh');
  writeFileSync(gh, `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$GH_LOG"
if [ "$1" = auth ]; then [ "\${GH_AUTH:-ok}" = ok ] && exit 0 || exit 1; fi
if [ "$1" = api ]; then printf '%s\\n' "\${GH_PUSH_PERMISSION:-true}"; exit 0; fi
headRef=
baseRef=
body=
if [ -z "$headRef" ]; then headRef="$(git --git-dir="$GH_BARE" for-each-ref --format='%(refname:short)' refs/heads/fix | head -n 1)"; fi
if [ -z "$baseRef" ]; then baseRef=main; fi
previous=
for arg in "$@"; do
  [ "$previous" = --head ] && headRef="$arg"
  [ "$previous" = --base ] && baseRef="$arg"
  [ "$previous" = --body ] && body="$arg"
  previous="$arg"
done
headRef="\${headRef#*:}"
prState="\${GH_PR_STATE:-OPEN}"
cross=false
[ "\${GH_CROSS:-0}" = 1 ] && cross=true
headSha="$(git --git-dir="$GH_BARE" rev-parse "refs/heads/$headRef" 2>/dev/null || true)"
baseSha="$(git --git-dir="$GH_BARE" rev-parse "refs/heads/$baseRef" 2>/dev/null || true)"
if [ "\${GH_PR_BODY+x}" = x ]; then
  prBody="$GH_PR_BODY"
elif [ -n "\${GH_BODY:-}" ] && [ -f "$GH_BODY" ]; then
  prBody="$(cat "$GH_BODY")"
else
  prBody='Change the value.'
fi
bodyJson="$("$GH_REAL_NODE" -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$prBody")"
if [ "$1 $2" = "pr list" ]; then
  if [ "\${GH_EXISTING:-0}" = 1 ]; then
    [ "\${GH_WRONG:-0}" = sha ] && headSha=deadbeef
    [ "\${GH_WRONG:-0}" = base ] && baseRef=other
    printf '[{"number":7,"url":"https://github.com/acme/demo/pull/7","body":%s,"state":"%s","isCrossRepository":%s,"headRefName":"%s","headRefOid":"%s","baseRefName":"%s","baseRefOid":"%s"}]\\n' "$bodyJson" "$prState" "$cross" "$headRef" "$headSha" "$baseRef" "$baseSha"
  else
    printf '[]\\n'
  fi
  exit 0
fi
if [ "$1 $2" = "pr create" ]; then
  [ -z "\${GH_BODY:-}" ] || printf '%s' "$body" > "$GH_BODY"
  printf '%s\\n' https://github.com/acme/demo/pull/7
  exit 0
fi
if [ "$1 $2" = "pr view" ]; then
  [ "\${GH_WRONG:-0}" = sha ] && headSha=deadbeef
  [ "\${GH_WRONG:-0}" = base ] && baseRef=other
  if [ "\${GH_OMIT_PR_BODY:-0}" = 1 ]; then
    printf '{"number":7,"url":"https://github.com/acme/demo/pull/7","state":"%s","isCrossRepository":%s,"headRefName":"%s","headRefOid":"%s","baseRefName":"%s","baseRefOid":"%s"}\\n' "$prState" "$cross" "$headRef" "$headSha" "$baseRef" "$baseSha"
  else
    printf '{"number":7,"url":"https://github.com/acme/demo/pull/7","body":%s,"state":"%s","isCrossRepository":%s,"headRefName":"%s","headRefOid":"%s","baseRefName":"%s","baseRefOid":"%s"}\\n' "$bodyJson" "$prState" "$cross" "$headRef" "$headSha" "$baseRef" "$baseSha"
  fi
  exit 0
fi
exit 1
`);
  const fakeGit = join(bin, 'git');
  writeFileSync(fakeGit, `#!/usr/bin/env bash
if [ "$1 $2 $3" = "remote get-url --push" ]; then
  printf '%s\\n' "\${GH_PUSH_URL:-git@github.com:acme/demo.git}"
  exit 0
fi
if [ "$1 $2 $3" = "remote get-url --all" ]; then
  printf '%s\\n' git@github.com:acme/demo.git
  exit 0
fi
exec "$GH_REAL_GIT" "$@"
`);
  requireSuccess(command(repo, 'chmod', ['+x', fakeGit]));
  requireSuccess(command(repo, 'chmod', ['+x', gh]));
  return bin;
}

test('rejects an unknown command', () => {
  const result = loop(process.cwd(), 'unknown');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage/);
});

test('rejects a missing run token', () => {
  const repo = mkdtempSync(join(tmpdir(), 'engineering-loop-'));
  try {
    mkdirSync(join(repo, '.omp', 'runtime', 'engineering-loop'), { recursive: true });
    const result = loop(repo, 'status', '--repo', repo, '--token', '0'.repeat(36));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unknown engineering-loop run token/);
  } finally {
    cleanup(repo);
  }
});

test('schema fixtures retain task and conditional publication contracts', () => {
  const schema = JSON.parse(readFileSync('engineering-loop/schemas/engineering-loop.schema.json', 'utf8'));
  assert.equal(schema.properties.schemaVersion.const, 1);
  assert.deepEqual(schema.properties.finalAction.enum, ['report', 'pull-request']);
  assert.equal(schema.properties.pullRequest.properties.provider.const, 'github');
  assert.equal(schema.allOf[0].then.required[0], 'pullRequest');
  const taskSchema = JSON.parse(readFileSync('engineering-loop/schemas/task.schema.json', 'utf8'));
  const issue = taskSchema.properties.sourceIssue;
  assert.equal(issue.additionalProperties, false);
  assert.deepEqual(issue.required, ['provider', 'repository', 'number', 'closeOnMerge']);
  assert.equal(issue.properties.provider.const, 'github');
  assert.equal(issue.properties.repository.pattern, '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$');
  assert.equal(issue.properties.number.minimum, 1);
  assert.equal(issue.properties.closeOnMerge.type, 'boolean');
});

test('accepts sourceIssue in report mode without publication linkage', () => {
  const repo = createRepo();
  try {
    const task = writeTask(repo, 'REPORT-ISSUE', {
      provider: 'github', repository: 'acme/other', number: 42, closeOnMerge: true,
    }, 'https://github.com/acme/other/issues/42');
    const result = requireSuccess(loop(repo, 'init', '--repo', repo, '--task', task));
    const state = JSON.parse(readFileSync(join(repo, '.omp', 'runtime', 'engineering-loop', JSON.parse(result.stdout).token, 'state.json'), 'utf8'));
    assert.equal(state.publication, undefined);
  } finally {
    cleanup(repo);
  }
});

test('rejects raw GitHub closing directives for absent, false, and other source issues', () => {
  const cases = [
    { id: 'RAW-ABSENT', body: 'Closes #42' },
    {
      id: 'RAW-FALSE',
      body: 'fixed acme/demo#42',
      sourceIssue: { provider: 'github', repository: 'acme/demo', number: 42, closeOnMerge: false },
    },
    {
      id: 'RAW-OTHER',
      body: 'Resolve https://github.com/acme/demo/issues/43',
      sourceIssue: { provider: 'github', repository: 'acme/demo', number: 42, closeOnMerge: true },
      sourceUrl: 'https://github.com/acme/demo/issues/42',
    },
  ];
  for (const entry of cases) {
    const repo = createRepo();
    try {
      const taskPath = writeTask(repo, entry.id, entry.sourceIssue, entry.sourceUrl);
      const task = JSON.parse(readFileSync(taskPath, 'utf8'));
      task.body = entry.body;
      writeFileSync(taskPath, `${JSON.stringify(task)}\n`);
      const result = loop(repo, 'init', '--repo', repo, '--task', taskPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /closing directives/);
      assert.equal(existsSync(join(repo, '.omp', 'runtime')), false);
      assert.equal(command(repo, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/fix/${entry.id}`]).status, 1);
    } finally {
      cleanup(repo);
    }
  }
});

test('rejects a closing sourceIssue whose sourceUrl does not match before writes', () => {
  const repo = createRepo();
  try {
    const task = writeTask(repo, 'URL-MISMATCH', {
      provider: 'github', repository: 'acme/demo', number: 42, closeOnMerge: true,
    }, 'https://github.com/acme/demo/issues/43');
    const result = loop(repo, 'init', '--repo', repo, '--task', task);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /sourceUrl must match/);
    assert.equal(existsSync(join(repo, '.omp', 'runtime')), false);
  } finally {
    cleanup(repo);
  }
});

test('rejects invalid conditional pull-request config before initialization', () => {
  const repo = createRepo();
  try {
    const config = JSON.parse(readFileSync(join(repo, '.omp', 'engineering-loop.json'), 'utf8'));
    config.finalAction = 'pull-request';
    commitConfig(repo, config);
    const result = loop(repo, 'init', '--repo', repo, '--task', writeTask(repo, 'INVALID-CONFIG-1'));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid engineering-loop config/);
    assert.equal(existsSync(join(repo, '.omp', 'runtime')), false);
  } finally {
    cleanup(repo);
  }
});

test('custom validation tool loads from a discovered JavaScript module', async () => {
  const { default: factory } = await import('../tools/loop-validate.js');
  const tool = factory({
    zod: {
      object: (shape) => shape,
      string: () => ({ regex: () => ({}) }),
    },
  });
  assert.equal(tool.name, 'loop_validate');
  assert.equal(typeof tool.execute, 'function');
});

test('completes a clean candidate lifecycle and preserves its branch', () => {
  const repo = createRepo();
  try {
    const run = initRun(repo, 'PASS-1');
    const sha = commitCandidate(run);
    const candidate = requireSuccess(loop(repo, 'candidate', '--repo', repo, '--token', run.token));
    assert.equal(JSON.parse(candidate.stdout).candidateCommit, sha);
    requireSuccess(loop(repo, 'validate', '--repo', repo, '--token', run.token));
    writeAttestation(repo, run.token, sha);
    const finalized = requireSuccess(loop(repo, 'finalize', '--repo', repo, '--token', run.token));
    assert.equal(JSON.parse(finalized.stdout).candidateCommit, sha);
    assert.equal(existsSync(run.worktree), false);
    assert.equal(requireSuccess(command(repo, 'git', ['rev-parse', 'fix/PASS-1'])).stdout.trim(), sha);
  } finally {
    cleanup(repo);
  }
});

test('rejects dirty candidates and protected path changes', () => {
  const repo = createRepo();
  try {
    const dirty = initRun(repo, 'DIRTY-1');
    commitCandidate(dirty);
    writeFileSync(join(dirty.worktree, 'app', 'value.txt'), 'changed after commit\n');
    const dirtyResult = loop(repo, 'candidate', '--repo', repo, '--token', dirty.token);
    assert.notEqual(dirtyResult.status, 0);
    assert.match(dirtyResult.stderr, /dirty/);
    requireSuccess(command(repo, 'git', ['worktree', 'remove', '--force', dirty.worktree]));
    requireSuccess(command(repo, 'git', ['branch', '-D', dirty.branch]));

    const protectedRun = initRun(repo, 'PROTECTED-1');
    writeFileSync(join(protectedRun.worktree, 'scripts', 'validate.sh'), '#!/usr/bin/env bash\nexit 0\n');
    requireSuccess(command(protectedRun.worktree, 'git', ['add', 'scripts/validate.sh']));
    requireSuccess(command(protectedRun.worktree, 'git', ['commit', '-qm', 'tamper validator']));
    const protectedResult = loop(repo, 'candidate', '--repo', repo, '--token', protectedRun.token);
    assert.notEqual(protectedResult.status, 0);
    assert.match(protectedResult.stderr, /protected path/);
    requireSuccess(command(repo, 'git', ['worktree', 'remove', '--force', protectedRun.worktree]));
    requireSuccess(command(repo, 'git', ['branch', '-D', protectedRun.branch]));
  } finally {
    cleanup(repo);
  }
});

test('rejects a detached candidate worktree', () => {
  const repo = createRepo();
  try {
    const run = initRun(repo, 'DETACHED-1');
    commitCandidate(run);
    requireSuccess(command(run.worktree, 'git', ['checkout', '--detach']));
    writeFileSync(join(run.worktree, 'app', 'value.txt'), 'detached candidate\n');
    requireSuccess(command(run.worktree, 'git', ['add', 'app/value.txt']));
    requireSuccess(command(run.worktree, 'git', ['commit', '-qm', 'detached candidate']));
    const result = loop(repo, 'candidate', '--repo', repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /detached/);
    requireSuccess(command(repo, 'git', ['worktree', 'remove', '--force', run.worktree]));
    requireSuccess(command(repo, 'git', ['branch', '-D', run.branch]));
  } finally {
    cleanup(repo);
  }
});

test('requires matching attestation and an unchanged candidate at finalize', () => {
  const repo = createRepo();
  try {
    const run = initRun(repo, 'ATTEST-1');
    const sha = commitCandidate(run);
    requireSuccess(loop(repo, 'candidate', '--repo', repo, '--token', run.token));
    requireSuccess(loop(repo, 'validate', '--repo', repo, '--token', run.token));
    const missing = loop(repo, 'finalize', '--repo', repo, '--token', run.token);
    assert.notEqual(missing.status, 0);
    writeAttestation(repo, run.token, sha);
    const evidenceFile = join(repo, '.omp', 'runtime', 'engineering-loop', run.token, 'evidence.json');
    const evidenceText = readFileSync(evidenceFile, 'utf8');
    writeFileSync(evidenceFile, `${evidenceText}\n`);
    const tamperedEvidence = loop(repo, 'finalize', '--repo', repo, '--token', run.token);
    assert.notEqual(tamperedEvidence.status, 0);
    assert.match(tamperedEvidence.stderr, /attestation does not match evidence/);
    writeFileSync(evidenceFile, evidenceText);
    writeFileSync(join(run.worktree, 'app', 'value.txt'), 'committed after validation\n');
    requireSuccess(command(run.worktree, 'git', ['add', 'app/value.txt']));
    requireSuccess(command(run.worktree, 'git', ['commit', '-qm', 'change after validation']));
    const changedCommit = loop(repo, 'finalize', '--repo', repo, '--token', run.token);
    assert.notEqual(changedCommit.status, 0);
    assert.match(changedCommit.stderr, /SHA changed after validation/);
    writeFileSync(join(run.worktree, 'app', 'value.txt'), 'changed after validation\n');
    const changed = loop(repo, 'finalize', '--repo', repo, '--token', run.token);
    assert.notEqual(changed.status, 0);
    assert.match(changed.stderr, /dirty/);
    requireSuccess(command(repo, 'git', ['worktree', 'remove', '--force', run.worktree]));
    requireSuccess(command(repo, 'git', ['branch', '-D', run.branch]));
  } finally {
    cleanup(repo);
  }
});

test('uses committed adapter config and records prepare failures', () => {
  const repo = createRepo({ prepare: 'echo prepare failed >&2\nexit 9' });
  try {
    const config = join(repo, '.omp', 'engineering-loop.json');
    const dirty = JSON.parse(readFileSync(config, 'utf8'));
    dirty.prepare = '../outside.sh';
    writeFileSync(config, `${JSON.stringify(dirty, null, 2)}\n`);
    const result = loop(repo, 'init', '--repo', repo, '--task', writeTask(repo, 'PREPARE-1'));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /prepare failed/);
    const runtime = join(repo, '.omp', 'runtime', 'engineering-loop');
    const [token] = readdirSync(runtime);
    const state = JSON.parse(readFileSync(join(runtime, token, 'state.json'), 'utf8'));
    assert.equal(state.config.prepare, 'scripts/prepare.sh');
    assert.equal(state.status, 'prepare_failed');
    assert.equal(state.prepare.exitCode, 9);
    requireSuccess(command(repo, 'git', ['worktree', 'remove', '--force', state.worktree]));
    requireSuccess(command(repo, 'git', ['branch', '-D', state.branch]));
  } finally {
    cleanup(repo);
  }
});

function publicationEnvironment(repo, bare, overrides = {}) {
  const bin = createFakeGh(repo);
  return {
    PATH: `${bin}:${process.env.PATH}`,
    GH_BARE: bare,
    GH_REAL_GIT: '/usr/bin/git',
    GH_REAL_NODE: process.execPath,
    GH_LOG: join(repo, 'gh.log'),
    GH_BODY: join(repo, 'gh-body'),
    ...overrides,
  };
}

function passedPublicationRun(repo, env, id, sourceIssue, sourceUrl) {
  const init = requireSuccess(loopWithEnv(repo, env, 'init', '--repo', repo, '--task', writeTask(repo, id, sourceIssue, sourceUrl)));
  const run = JSON.parse(init.stdout);
  const sha = commitCandidate(run);
  requireSuccess(loop(repo, 'candidate', '--repo', repo, '--token', run.token));
  requireSuccess(loop(repo, 'validate', '--repo', repo, '--token', run.token));
  writeAttestation(repo, run.token, sha);
  return { run, sha };
}

test('pull-request preflight fails before runtime or worktree writes', () => {
  const { repo, bare } = createPublicationRepo();
  try {
    const env = publicationEnvironment(repo, bare, { GH_AUTH: 'fail' });
    const result = loopWithEnv(repo, env, 'init', '--repo', repo, '--task', writeTask(repo, 'PREFLIGHT-1'));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /authentication/);
    assert.equal(existsSync(join(repo, '.omp', 'runtime')), false);
    assert.equal(command(repo, 'git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/PREFLIGHT-1']).status, 1);
  } finally {
    cleanup(repo);
    rmSync(bare, { recursive: true, force: true });
  }
});

test('rejects malformed and cross-repository closing configuration before writes', () => {
  const malformed = createRepo();
  const publication = createPublicationRepo();
  try {
    const malformedTask = writeTask(malformed, 'MALFORMED-ISSUE', {
      provider: 'github', repository: 'acme/demo', number: 0, closeOnMerge: true,
    });
    const malformedResult = loop(malformed, 'init', '--repo', malformed, '--task', malformedTask);
    assert.notEqual(malformedResult.status, 0);
    assert.match(malformedResult.stderr, /sourceIssue/);
    assert.equal(existsSync(join(malformed, '.omp', 'runtime')), false);
    assert.equal(command(malformed, 'git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/MALFORMED-ISSUE']).status, 1);

    const env = publicationEnvironment(publication.repo, publication.bare);
    const crossTask = writeTask(publication.repo, 'CROSS-ISSUE', {
      provider: 'github', repository: 'acme/other', number: 42, closeOnMerge: true,
    }, 'https://github.com/acme/other/issues/42');
    const crossResult = loopWithEnv(publication.repo, env, 'init', '--repo', publication.repo, '--task', crossTask);
    assert.notEqual(crossResult.status, 0);
    assert.match(crossResult.stderr, /Closing source issue/);
    assert.equal(existsSync(join(publication.repo, '.omp', 'runtime')), false);
    assert.equal(command(publication.repo, 'git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/CROSS-ISSUE']).status, 1);
    assert.equal(existsSync(env.GH_LOG), false);
  } finally {
    cleanup(malformed);
    cleanup(publication.repo);
    rmSync(publication.bare, { recursive: true, force: true });
  }
});

test('publishes the exact candidate SHA with one human-merge issue linkage', () => {
  const { repo, bare } = createPublicationRepo();
  try {
    const env = publicationEnvironment(repo, bare);
    const sourceIssue = { provider: 'github', repository: 'AcMe/DeMo', number: 42, closeOnMerge: true };
    const { run, sha } = passedPublicationRun(repo, env, 'PR-1', sourceIssue, 'https://GitHub.com/aCmE/dEmO/issues/42');
    const finalized = requireSuccess(loopWithEnv(repo, env, 'finalize', '--repo', repo, '--token', run.token));
    const result = JSON.parse(finalized.stdout);
    assert.equal(result.candidateCommit, sha);
    assert.deepEqual(result.pullRequest, { number: 7, url: 'https://github.com/acme/demo/pull/7' });
    assert.equal(readFileSync(env.GH_BODY, 'utf8'), 'Change the value.\n\nCloses #42');
    assert.equal(requireSuccess(command(repo, 'git', ['--git-dir', bare, 'rev-parse', 'refs/heads/fix/PR-1'])).stdout.trim(), sha);
    const state = JSON.parse(readFileSync(join(repo, '.omp', 'runtime', 'engineering-loop', run.token, 'state.json'), 'utf8'));
    assert.equal(state.published.candidateCommit, sha);
    assert.equal(state.publication.repository, 'acme/demo');
    assert.equal(state.finalized, true);
    assert.equal(readdirSync(join(repo, '.omp', 'runtime', 'engineering-loop', run.token)).some((name) => name.includes('.state.json.') && name.endsWith('.tmp')), false);
    const retry = requireSuccess(loopWithEnv(repo, env, 'finalize', '--repo', repo, '--token', run.token));
    assert.deepEqual(JSON.parse(retry.stdout), result);
    assert.equal(readFileSync(env.GH_LOG, 'utf8').split('\n').filter((line) => line.startsWith('pr create')).length, 1);
  } finally {
    cleanup(repo);
    rmSync(bare, { recursive: true, force: true });
  }
});

test('reuses an existing matching open pull request without creating another', () => {
  const { repo, bare } = createPublicationRepo();
  try {
    const env = publicationEnvironment(repo, bare, { GH_EXISTING: '1' });
    const { run, sha } = passedPublicationRun(repo, env, 'EXISTING-1');
    requireSuccess(command(repo, 'git', ['push', '-q', 'origin', `${sha}:refs/heads/${run.branch}`]));
    const finalized = requireSuccess(loopWithEnv(repo, env, 'finalize', '--repo', repo, '--token', run.token));
    assert.equal(JSON.parse(finalized.stdout).pullRequest.number, 7);
    assert.equal(readFileSync(env.GH_LOG, 'utf8').includes('pr create'), false);
  } finally {
    cleanup(repo);
    rmSync(bare, { recursive: true, force: true });
  }
});

test('omits issue linkage when sourceIssue is absent or false', () => {
  const { repo, bare } = createPublicationRepo();
  try {
    const env = publicationEnvironment(repo, bare);
    const absent = passedPublicationRun(repo, env, 'NO-ISSUE');
    requireSuccess(loopWithEnv(repo, env, 'finalize', '--repo', repo, '--token', absent.run.token));
    assert.equal(readFileSync(env.GH_BODY, 'utf8'), 'Change the value.');

    const disabled = passedPublicationRun(repo, env, 'FALSE-ISSUE', {
      provider: 'github', repository: 'acme/other', number: 42, closeOnMerge: false,
    });

    requireSuccess(loopWithEnv(repo, env, 'finalize', '--repo', repo, '--token', disabled.run.token));
    assert.equal(readFileSync(env.GH_BODY, 'utf8'), 'Change the value.');
  } finally {
    cleanup(repo);
    rmSync(bare, { recursive: true, force: true });
  }
});
test('fails closed when a matching pull request body is tampered, wrong, or missing', () => {
  const cases = [
    { label: 'TAMPERED-BODY', env: { GH_PR_BODY: 'Tampered.' } },
    { label: 'WRONG-BODY', env: { GH_PR_BODY: 'Change the value.\n\nCloses #42' } },
    { label: 'MISSING-BODY', env: { GH_OMIT_PR_BODY: '1' } },
  ];
  for (const entry of cases) {
    const { repo, bare } = createPublicationRepo();
    try {
      const env = publicationEnvironment(repo, bare, { GH_EXISTING: '1', ...entry.env });
      const { run, sha } = passedPublicationRun(repo, env, entry.label);
      requireSuccess(command(repo, 'git', ['push', '-q', 'origin', `${sha}:refs/heads/${run.branch}`]));
      const result = loopWithEnv(repo, env, 'finalize', '--repo', repo, '--token', run.token);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /body/);
      assert.equal(readFileSync(env.GH_LOG, 'utf8').includes('pr create'), false);
    } finally {
      cleanup(repo);
      rmSync(bare, { recursive: true, force: true });
    }
  }
});

test('refuses a conflicting remote branch and mismatched pull request metadata', () => {
  const conflict = createPublicationRepo();
  try {
    const env = publicationEnvironment(conflict.repo, conflict.bare);
    const { run } = passedPublicationRun(conflict.repo, env, 'CONFLICT-1');
    const base = requireSuccess(command(conflict.repo, 'git', ['--git-dir', conflict.bare, 'rev-parse', 'refs/heads/main'])).stdout.trim();
    requireSuccess(command(conflict.repo, 'git', ['--git-dir', conflict.bare, 'update-ref', 'refs/heads/fix/CONFLICT-1', base]));
    const result = loopWithEnv(conflict.repo, env, 'finalize', '--repo', conflict.repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /conflicts/);
    assert.equal(readFileSync(env.GH_LOG, 'utf8').includes('pr create'), false);
  } finally {
    cleanup(conflict.repo);
    rmSync(conflict.bare, { recursive: true, force: true });
  }

  const wrong = createPublicationRepo();
  try {
    const env = publicationEnvironment(wrong.repo, wrong.bare, { GH_WRONG: 'sha' });
    const { run } = passedPublicationRun(wrong.repo, env, 'WRONG-1');
    const result = loopWithEnv(wrong.repo, env, 'finalize', '--repo', wrong.repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match/);
  } finally {
    cleanup(wrong.repo);
    rmSync(wrong.bare, { recursive: true, force: true });
  }

  const wrongBase = createPublicationRepo();
  try {
    const env = publicationEnvironment(wrongBase.repo, wrongBase.bare, { GH_WRONG: 'base' });
    const { run } = passedPublicationRun(wrongBase.repo, env, 'WRONG-BASE-1');
    const result = loopWithEnv(wrongBase.repo, env, 'finalize', '--repo', wrongBase.repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match/);
  } finally {
    cleanup(wrongBase.repo);
    rmSync(wrongBase.bare, { recursive: true, force: true });
  }
});

test('does not remove a changed worktree while resuming published state', () => {
  const repo = createRepo();
  try {
    const run = initRun(repo, 'PUBLISHED-1');
    const sha = commitCandidate(run);
    requireSuccess(loop(repo, 'candidate', '--repo', repo, '--token', run.token));
    requireSuccess(loop(repo, 'validate', '--repo', repo, '--token', run.token));
    writeAttestation(repo, run.token, sha);
    const stateFile = join(repo, '.omp', 'runtime', 'engineering-loop', run.token, 'state.json');
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    state.status = 'published';
    state.published = { candidateCommit: sha, number: 7, url: 'https://github.com/acme/demo/pull/7' };
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    writeFileSync(join(run.worktree, 'app', 'value.txt'), 'changed after publication\n');
    requireSuccess(command(run.worktree, 'git', ['add', 'app/value.txt']));
    requireSuccess(command(run.worktree, 'git', ['commit', '-qm', 'change after publication']));
    const result = loop(repo, 'finalize', '--repo', repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SHA changed after publication/);
    assert.equal(existsSync(run.worktree), true);
  } finally {
    cleanup(repo);
  }
});

test('fails closed for divergent base commits and push URL mismatches before worktree creation', () => {
  const divergent = createPublicationRepo();
  try {
    const env = publicationEnvironment(divergent.repo, divergent.bare);
    writeFileSync(join(divergent.repo, 'app', 'value.txt'), 'ahead of base\n');
    requireSuccess(command(divergent.repo, 'git', ['add', 'app/value.txt']));
    requireSuccess(command(divergent.repo, 'git', ['commit', '-qm', 'ahead of remote base']));
    const result = loopWithEnv(divergent.repo, env, 'init', '--repo', divergent.repo, '--task', writeTask(divergent.repo, 'DIVERGENT-1'));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must match the remote base/);
    assert.equal(existsSync(join(divergent.repo, '.omp', 'runtime')), false);
  } finally {
    cleanup(divergent.repo);
    rmSync(divergent.bare, { recursive: true, force: true });
  }

  const mismatch = createPublicationRepo();
  try {
    const env = publicationEnvironment(mismatch.repo, mismatch.bare, { GH_PUSH_URL: 'git@github.com:evil/repo.git' });
    const result = loopWithEnv(mismatch.repo, env, 'init', '--repo', mismatch.repo, '--task', writeTask(mismatch.repo, 'PUSHURL-1'));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /do not identify/);
    assert.equal(existsSync(join(mismatch.repo, '.omp', 'runtime')), false);
  } finally {
    cleanup(mismatch.repo);
    rmSync(mismatch.bare, { recursive: true, force: true });
  }
});

test('refuses closed or cross-repository pull requests during publication and resume', () => {
  const closed = createPublicationRepo();

  const cross = createPublicationRepo();
  try {
    const env = publicationEnvironment(cross.repo, cross.bare, { GH_CROSS: '1' });
    const { run } = passedPublicationRun(cross.repo, env, 'CROSS-1');
    const result = loopWithEnv(cross.repo, env, 'finalize', '--repo', cross.repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match/);
  } finally {
    cleanup(cross.repo);
    rmSync(cross.bare, { recursive: true, force: true });
  }
  try {
    const env = publicationEnvironment(closed.repo, closed.bare, { GH_EXISTING: '1', GH_PR_STATE: 'CLOSED' });
    const { run } = passedPublicationRun(closed.repo, env, 'CLOSED-1');
    const result = loopWithEnv(closed.repo, env, 'finalize', '--repo', closed.repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Matching pull request is CLOSED/);
  } finally {
    cleanup(closed.repo);
    rmSync(closed.bare, { recursive: true, force: true });
  }

  const resumed = createPublicationRepo();
  try {
    const env = publicationEnvironment(resumed.repo, resumed.bare, { GH_PR_STATE: 'CLOSED' });
    const { run, sha } = passedPublicationRun(resumed.repo, env, 'RESUME-CLOSED-1');
    requireSuccess(command(resumed.repo, 'git', ['push', '-q', 'origin', `${sha}:refs/heads/${run.branch}`]));
    const stateFile = join(resumed.repo, '.omp', 'runtime', 'engineering-loop', run.token, 'state.json');
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    state.status = 'published';
    state.published = { ...state.publication, branch: run.branch, candidateCommit: sha, number: 7, url: 'https://github.com/acme/demo/pull/7' };
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    const result = loopWithEnv(resumed.repo, env, 'finalize', '--repo', resumed.repo, '--token', run.token);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match/);
    assert.equal(existsSync(run.worktree), true);
  } finally {
    cleanup(resumed.repo);
    rmSync(resumed.bare, { recursive: true, force: true });
  }
});
