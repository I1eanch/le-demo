#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const command = args.shift();
const value = (name) => {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const fail = (message) => { console.error(message); process.exitCode = 1; throw new Error(message); };
const run = (cwd, command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, { cwd, encoding: 'utf8', ...options });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};
const git = (cwd, commandArgs) => {
  const result = run(cwd, 'git', commandArgs);
  if (result.code !== 0) fail(result.stderr.trim() || `git ${commandArgs.join(' ')} failed`);
  return result.stdout.trim();
};
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const runtimeRoot = (repo) => join(repo, '.omp', 'runtime', 'engineering-loop');
const statePath = (repo, token) => join(runtimeRoot(repo), token, 'state.json');
const getState = (repo, token) => {
  const file = statePath(repo, token);
  if (!existsSync(file)) fail('Unknown engineering-loop run token');
  return { file, state: readJson(file) };
};
const assertConfig = (config) => {
  const required = ['schemaVersion', 'projectRoot', 'branchPrefix', 'prepare', 'validate', 'protectedPaths', 'finalAction'];
  if (required.some((key) => !(key in config)) || config.schemaVersion !== 1 || config.finalAction !== 'report') fail('Invalid engineering-loop config');
  if (!config.branchPrefix.endsWith('/') || !Array.isArray(config.protectedPaths) || config.protectedPaths.length === 0) fail('Invalid engineering-loop config');
};
const changedPaths = (repo, base, candidate) => git(repo, ['diff', '--name-only', `${base}..${candidate}`]).split('\n').filter(Boolean);
const assertCandidate = (repo, state) => {
  const head = git(state.worktree, ['rev-parse', 'HEAD']);
  if (head === state.baseCommit) fail('Candidate has no commit');
  if (git(state.worktree, ['merge-base', state.baseCommit, head]) !== state.baseCommit) fail('Candidate is not based on base commit');
  if (run(state.worktree, 'git', ['status', '--porcelain']).stdout.trim()) fail('Candidate worktree is dirty');
  const paths = changedPaths(repo, state.baseCommit, head);
  if (paths.some((path) => state.config.protectedPaths.includes(path))) fail('Candidate changed protected path');
  if (state.task.allowedPaths && paths.some((path) => !state.task.allowedPaths.includes(path))) fail('Candidate changed disallowed path');
  return { head, paths };
};

if (command === 'init') {
  const repo = resolve(value('--repo') ?? process.cwd());
  const taskFile = resolve(value('--task') ?? fail('Missing --task'));
  const configFile = join(repo, '.omp', 'engineering-loop.json');
  if (!existsSync(configFile)) fail('Missing .omp/engineering-loop.json');
  const config = readJson(configFile); assertConfig(config);
  const task = readJson(taskFile);
  if (!task.id || !task.title || !Array.isArray(task.acceptanceCriteria)) fail('Invalid task JSON');
  const baseCommit = git(repo, ['rev-parse', 'HEAD']);
  for (const path of ['.omp/engineering-loop.json', config.prepare, config.validate]) git(repo, ['cat-file', '-e', `${baseCommit}:${path}`]);
  const token = randomBytes(18).toString('hex');
  const runDir = join(runtimeRoot(repo), token); mkdirSync(join(runDir, 'trusted'), { recursive: true });
  const worktree = join(dirname(repo), `${basename(repo)}-loop-${token.slice(0, 8)}`);
  const branch = `${config.branchPrefix}${task.id}`;
  if (run(repo, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0) fail(`Branch already exists: ${branch}`);
  for (const source of ['.omp/engineering-loop.json', config.prepare, config.validate]) {
    const content = git(repo, ['show', `${baseCommit}:${source}`]);
    const target = join(runDir, 'trusted', basename(source));
    writeFileSync(target, content);
  }
  writeJson(join(runDir, 'task.json'), task);
  const added = run(repo, 'git', ['worktree', 'add', worktree, '-b', branch, baseCommit]);
  if (added.code !== 0) fail(added.stderr.trim() || 'Unable to create worktree');
  const prepare = join(runDir, 'trusted', basename(config.prepare));
  const prepared = run(repo, 'bash', [prepare, worktree]);
  if (prepared.code !== 0) fail(prepared.stderr || prepared.stdout || 'Prepare failed');
  const state = { token, repo, baseCommit, branch, worktree, runDir, config, task, trusted: { prepare: hash(readFileSync(prepare)), validate: hash(readFileSync(join(runDir, 'trusted', basename(config.validate)))) } };
  writeJson(join(runDir, 'state.json'), state);
  console.log(JSON.stringify({ token, branch, worktree, baseCommit }));
} else if (command === 'candidate') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  const { file, state } = getState(repo, token); const candidate = assertCandidate(repo, state);
  state.candidateCommit = candidate.head; state.changedPaths = candidate.paths; writeJson(file, state);
  console.log(JSON.stringify({ candidateCommit: candidate.head, changedPaths: candidate.paths }));
} else if (command === 'validate') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  const { file, state } = getState(repo, token); const before = assertCandidate(repo, state);
  if (state.candidateCommit !== before.head) fail('Candidate SHA was not approved');
  const validator = join(state.runDir, 'trusted', basename(state.config.validate));
  const taskFile = join(state.runDir, 'task.json');
  const result = run(repo, 'bash', [validator, state.worktree, taskFile]);
  const after = assertCandidate(repo, state);
  if (after.head !== before.head) fail('Candidate SHA changed during validation');
  const evidence = { token, candidateCommit: before.head, exitCode: result.code, stdout: result.stdout, stderr: result.stderr, validatorHash: state.trusted.validate, passed: result.code === 0 && /VALIDATION_RESULT: PASS/.test(result.stdout) };
  writeJson(join(state.runDir, 'evidence.json'), evidence);
  process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = evidence.passed ? 0 : 1;
} else if (command === 'finalize') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  const { file, state } = getState(repo, token);
  const evidence = readJson(join(state.runDir, 'evidence.json'));
  const attestation = readJson(join(state.runDir, 'attestation.json'));
  if (!evidence.passed || evidence.candidateCommit !== state.candidateCommit) fail('Run is not eligible for PASS');
  if (attestation.verdict !== 'PASS' || attestation.candidateCommit !== state.candidateCommit) fail('Checker attestation does not match candidate');
  assertCandidate(repo, state);
  const removed = run(repo, 'git', ['worktree', 'remove', state.worktree]);
  if (removed.code !== 0) fail(removed.stderr.trim() || 'Unable to remove worktree');
  state.finalized = true; writeJson(file, state);
  console.log(JSON.stringify({ branch: state.branch, candidateCommit: state.candidateCommit }));
} else if (command === 'status') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  console.log(JSON.stringify(getState(repo, token).state));
} else fail('Usage: loopctl <init|candidate|validate|finalize|status>');
