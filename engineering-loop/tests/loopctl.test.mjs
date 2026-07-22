import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const cli = resolve('engineering-loop/skills/engineering-loop/bin/loopctl.mjs');

function command(cwd, program, args) {
  return spawnSync(program, args, { cwd, encoding: 'utf8' });
}

function loop(cwd, ...args) {
  return command(cwd, 'node', [cli, ...args]);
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

function writeTask(repo, id) {
  const task = join(repo, `${id}.json`);
  writeFileSync(task, `${JSON.stringify({
    id,
    title: 'Fix fixture',
    body: 'Change the value.',
    acceptanceCriteria: ['fixed'],
    sourceUrl: 'fixture://task',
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

test('schema fixture retains a versioned config contract', () => {
  const schema = JSON.parse(readFileSync('engineering-loop/schemas/engineering-loop.schema.json', 'utf8'));
  assert.equal(schema.properties.schemaVersion.const, 1);
  assert.equal(schema.properties.finalAction.const, 'report');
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
