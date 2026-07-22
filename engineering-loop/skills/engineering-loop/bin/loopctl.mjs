#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const command = args.shift();
const value = (name) => {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const fail = (message) => { console.error(message); process.exit(1); };
const run = (cwd, command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, { cwd, encoding: 'utf8', ...options });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};
const git = (cwd, commandArgs) => {
  const result = run(cwd, 'git', commandArgs);
  if (result.code !== 0) fail(result.stderr.trim() || `git ${commandArgs.join(' ')} failed`);
  return result.stdout.trim();
};
const gitFile = (repo, revision, path) => {
  const result = run(repo, 'git', ['show', `${revision}:${path}`]);
  if (result.code !== 0) fail(result.stderr.trim() || `Unable to read ${path} from ${revision}`);
  return result.stdout;
};
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const allowedConfigKeys = new Set(['schemaVersion', 'projectRoot', 'branchPrefix', 'prepare', 'validate', 'protectedPaths', 'finalAction']);
const allowedTaskKeys = new Set(['id', 'title', 'body', 'acceptanceCriteria', 'sourceUrl', 'allowedPaths']);
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const runtimeRoot = (repo) => join(repo, '.omp', 'runtime', 'engineering-loop');
const statePath = (repo, token) => join(runtimeRoot(repo), token, 'state.json');
const getState = (repo, token) => {
  if (typeof token !== 'string' || !/^[a-f0-9]{36}$/.test(token)) fail('Invalid engineering-loop run token');
  const file = statePath(repo, token);
  if (!existsSync(file)) fail('Unknown engineering-loop run token');
  return { file, state: readJson(file) };
};
const safeRelativePath = (path, label, allowDot = false) => {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\0') || path.includes('\\')) fail(`Invalid ${label}`);
  const normalized = normalize(path);
  if (normalized === '..' || normalized.startsWith(`..${sep}`) || (!allowDot && normalized === '.')) fail(`Invalid ${label}`);
  return normalized;
};
const assertConfig = (config) => {
  const required = ['schemaVersion', 'projectRoot', 'branchPrefix', 'prepare', 'validate', 'protectedPaths', 'finalAction'];
  if (!config || typeof config !== 'object' || Array.isArray(config) || required.some((key) => !(key in config))) fail('Invalid engineering-loop config');
  if (Object.keys(config).some((key) => !allowedConfigKeys.has(key))) fail('Invalid engineering-loop config');
  if (config.schemaVersion !== 1 || config.finalAction !== 'report' || config.projectRoot !== '.') fail('Invalid engineering-loop config');
  if (typeof config.branchPrefix !== 'string' || !/^[A-Za-z0-9._-]+\/$/.test(config.branchPrefix)) fail('Invalid engineering-loop config');
  config.prepare = safeRelativePath(config.prepare, 'prepare path');
  config.validate = safeRelativePath(config.validate, 'validate path');
  if (basename(config.prepare) === basename(config.validate)) fail('Prepare and validate scripts must have distinct file names');
  if (!Array.isArray(config.protectedPaths) || config.protectedPaths.length === 0 || new Set(config.protectedPaths).size !== config.protectedPaths.length) fail('Invalid engineering-loop config');
  config.protectedPaths = config.protectedPaths.map((path) => safeRelativePath(path, 'protected path'));
  for (const requiredPath of ['.omp/engineering-loop.json', config.prepare, config.validate]) {
    if (!config.protectedPaths.includes(requiredPath)) fail(`Protected paths must include ${requiredPath}`);
  }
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
const assertTask = (task) => {
  if (!task || typeof task !== 'object' || Array.isArray(task) || Object.keys(task).some((key) => !allowedTaskKeys.has(key))) fail('Invalid task JSON');
  if (typeof task.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(task.id) || typeof task.title !== 'string' || !task.title) fail('Invalid task JSON');
  if (typeof task.body !== 'string' || !task.body || typeof task.sourceUrl !== 'string') fail('Invalid task JSON');
  if (!Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length === 0 || task.acceptanceCriteria.some((criterion) => typeof criterion !== 'string' || !criterion)) fail('Invalid task JSON');
  if (task.allowedPaths !== undefined) {
    if (!Array.isArray(task.allowedPaths) || task.allowedPaths.length === 0 || new Set(task.allowedPaths).size !== task.allowedPaths.length) fail('Invalid task JSON');
    task.allowedPaths = task.allowedPaths.map((path) => safeRelativePath(path, 'allowed path'));
  }
};

if (command === 'init') {
  const repo = resolve(value('--repo') ?? process.cwd());
  const taskFile = resolve(value('--task') ?? fail('Missing --task'));
  const baseCommit = git(repo, ['rev-parse', 'HEAD']);
  const configPath = '.omp/engineering-loop.json';
  let config;
  try {
    config = JSON.parse(gitFile(repo, baseCommit, configPath));
  } catch (error) {
    fail(`Invalid engineering-loop config: ${error.message}`);
  }
  assertConfig(config);
  const task = readJson(taskFile);
  assertTask(task);
  for (const path of [configPath, config.prepare, config.validate]) git(repo, ['cat-file', '-e', `${baseCommit}:${path}`]);
  const token = randomBytes(18).toString('hex');
  const worktree = join(dirname(repo), `${basename(repo)}-loop-${token.slice(0, 8)}`);
  const branch = `${config.branchPrefix}${task.id}`;
  if (run(repo, 'git', ['check-ref-format', '--branch', branch]).code !== 0) fail(`Invalid branch name: ${branch}`);
  if (run(repo, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0) fail(`Branch already exists: ${branch}`);
  const runDir = join(runtimeRoot(repo), token); mkdirSync(join(runDir, 'trusted'), { recursive: true });
  for (const source of [configPath, config.prepare, config.validate]) {
    const content = gitFile(repo, baseCommit, source);
    const target = join(runDir, 'trusted', basename(source));
    writeFileSync(target, content);
  }
  const taskPath = join(runDir, 'task.json');
  writeJson(taskPath, task);
  const prepare = join(runDir, 'trusted', basename(config.prepare));
  const validator = join(runDir, 'trusted', basename(config.validate));
  const state = {
    token, repo, baseCommit, branch, worktree, runDir, config, task,
    trusted: { prepare: hash(readFileSync(prepare)), validate: hash(readFileSync(validator)), task: hash(readFileSync(taskPath)) },
    status: 'initializing',
  };
  const stateFile = join(runDir, 'state.json');
  writeJson(stateFile, state);
  const added = run(repo, 'git', ['worktree', 'add', worktree, '-b', branch, baseCommit]);
  if (added.code !== 0) {
    state.status = 'worktree_failed'; state.failure = added.stderr.trim() || 'Unable to create worktree'; writeJson(stateFile, state);
    fail(state.failure);
  }
  state.status = 'preparing'; writeJson(stateFile, state);
  const prepared = run(repo, 'bash', [prepare, worktree]);
  state.prepare = { exitCode: prepared.code, stdout: prepared.stdout, stderr: prepared.stderr };
  if (prepared.code !== 0) {
    state.status = 'prepare_failed'; writeJson(stateFile, state);
    fail(prepared.stderr || prepared.stdout || 'Prepare failed');
  }
  state.status = 'ready'; writeJson(stateFile, state);
  console.log(JSON.stringify({ token, branch, worktree, baseCommit }));
} else if (command === 'candidate') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  const { file, state } = getState(repo, token); const candidate = assertCandidate(repo, state);
  state.candidateCommit = candidate.head; state.changedPaths = candidate.paths; state.status = 'candidate'; writeJson(file, state);
  console.log(JSON.stringify({ candidateCommit: candidate.head, changedPaths: candidate.paths }));
} else if (command === 'validate') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  const { file, state } = getState(repo, token); const before = assertCandidate(repo, state);
  if (state.candidateCommit !== before.head) fail('Candidate SHA was not approved');
  const validator = join(state.runDir, 'trusted', basename(state.config.validate));
  const taskFile = join(state.runDir, 'task.json');
  if (hash(readFileSync(validator)) !== state.trusted.validate || hash(readFileSync(taskFile)) !== state.trusted.task) fail('Trusted runtime files changed');
  const result = run(repo, 'bash', [validator, state.worktree, taskFile]);
  const after = assertCandidate(repo, state);
  if (after.head !== before.head) fail('Candidate SHA changed during validation');
  const evidence = { token, candidateCommit: before.head, exitCode: result.code, stdout: result.stdout, stderr: result.stderr, validatorHash: state.trusted.validate, taskHash: state.trusted.task, passed: result.code === 0 && /VALIDATION_RESULT: PASS/.test(result.stdout) };
  writeJson(join(state.runDir, 'evidence.json'), evidence);
  state.status = evidence.passed ? 'validated_pass' : 'validated_fail'; writeJson(file, state);
  process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = evidence.passed ? 0 : 1;
} else if (command === 'finalize') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  const { file, state } = getState(repo, token);
  const evidenceFile = join(state.runDir, 'evidence.json');
  const evidenceText = readFileSync(evidenceFile, 'utf8');
  const evidence = JSON.parse(evidenceText);
  const attestation = readJson(join(state.runDir, 'attestation.json'));
  if (!evidence.passed || evidence.token !== token || evidence.candidateCommit !== state.candidateCommit || evidence.validatorHash !== state.trusted.validate || evidence.taskHash !== state.trusted.task) fail('Run is not eligible for PASS');
  if (attestation.verdict !== 'PASS' || attestation.candidateCommit !== state.candidateCommit || attestation.evidenceHash !== hash(evidenceText)) fail('Checker attestation does not match evidence');
  assertCandidate(repo, state);
  const removed = run(repo, 'git', ['worktree', 'remove', state.worktree]);
  if (removed.code !== 0) fail(removed.stderr.trim() || 'Unable to remove worktree');
  state.finalized = true; state.status = 'finalized'; writeJson(file, state);
  console.log(JSON.stringify({ branch: state.branch, candidateCommit: state.candidateCommit }));
} else if (command === 'status') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  console.log(JSON.stringify(getState(repo, token).state));
} else fail('Usage: loopctl <init|candidate|validate|finalize|status>');
