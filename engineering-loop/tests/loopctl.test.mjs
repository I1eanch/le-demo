import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const cli = resolve('engineering-loop/skills/engineering-loop/bin/loopctl.mjs');
const run = (...args) => spawnSync('node', [cli, ...args], { encoding: 'utf8' });

test('rejects an unknown command', () => {
  const result = run('unknown');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage/);
});

test('rejects a missing run token', () => {
  const repo = mkdtempSync(join(tmpdir(), 'engineering-loop-'));
  try {
    mkdirSync(join(repo, '.omp', 'runtime', 'engineering-loop'), { recursive: true });
    const result = run('status', '--repo', repo, '--token', '0'.repeat(36));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unknown engineering-loop run token/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('schema fixture retains a versioned config contract', () => {
  const schema = JSON.parse(readFileSync('engineering-loop/schemas/engineering-loop.schema.json', 'utf8'));
  assert.equal(schema.properties.schemaVersion.const, 1);
  assert.equal(schema.properties.finalAction.const, 'report');
});
