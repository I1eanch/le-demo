#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const command = args.shift();
const value = (name) => {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const fail = (message) => { console.error(message); process.exit(1); };
const run = (cwd, commandName, commandArgs, options = {}) => {
  const result = spawnSync(commandName, commandArgs, { cwd, encoding: 'utf8', ...options });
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
const allowedConfigKeys = new Set(['schemaVersion', 'projectRoot', 'branchPrefix', 'prepare', 'validate', 'protectedPaths', 'finalAction', 'pullRequest']);
const allowedTaskKeys = new Set(['id', 'title', 'body', 'acceptanceCriteria', 'sourceUrl', 'sourceIssue', 'allowedPaths']);
const writeJson = (file, value) => {
  const temporary = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
};
const hash = (content) => createHash('sha256').update(content).digest('hex');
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
const isPlainObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const isSafeRefName = (name) => typeof name === 'string'
  && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)
  && !name.includes('..') && !name.includes('//') && !name.includes('@{')
  && !name.endsWith('.') && !name.endsWith('/') && name !== '@';
const assertConfig = (config) => {
  const required = ['schemaVersion', 'projectRoot', 'branchPrefix', 'prepare', 'validate', 'protectedPaths', 'finalAction'];
  if (!isPlainObject(config) || required.some((key) => !(key in config))) fail('Invalid engineering-loop config');
  if (Object.keys(config).some((key) => !allowedConfigKeys.has(key))) fail('Invalid engineering-loop config');
  if (config.schemaVersion !== 1 || config.projectRoot !== '.') fail('Invalid engineering-loop config');
  if (config.finalAction !== 'report' && config.finalAction !== 'pull-request') fail('Invalid engineering-loop config');
  if (config.finalAction === 'report' && 'pullRequest' in config) fail('Invalid engineering-loop config');
  if (config.finalAction === 'pull-request') {
    if (!isPlainObject(config.pullRequest)
      || Object.keys(config.pullRequest).length !== 3
      || Object.keys(config.pullRequest).some((key) => !['provider', 'remote', 'baseBranch'].includes(key))
      || config.pullRequest.provider !== 'github'
      || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(config.pullRequest.remote)
      || !isSafeRefName(config.pullRequest.baseBranch)) fail('Invalid engineering-loop config');
  }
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
  const symbolicHead = run(state.worktree, 'git', ['symbolic-ref', '--quiet', 'HEAD']);
  if (symbolicHead.code !== 0) fail('Candidate worktree is detached');
  if (symbolicHead.stdout.trim() !== `refs/heads/${state.branch}`) fail('Candidate worktree is on an unexpected branch');
  if (git(repo, ['rev-parse', `refs/heads/${state.branch}`]) !== head) fail('Candidate branch does not match worktree HEAD');
  if (head === state.baseCommit) fail('Candidate has no commit');
  if (git(state.worktree, ['merge-base', state.baseCommit, head]) !== state.baseCommit) fail('Candidate is not based on base commit');
  if (run(state.worktree, 'git', ['status', '--porcelain']).stdout.trim()) fail('Candidate worktree is dirty');
  const paths = changedPaths(repo, state.baseCommit, head);
  if (paths.some((path) => state.config.protectedPaths.includes(path))) fail('Candidate changed protected path');
  if (state.task.allowedPaths && paths.some((path) => !state.task.allowedPaths.includes(path))) fail('Candidate changed disallowed path');
  return { head, paths };
};
const githubRepositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const canonicalGithubRepository = (repository) => repository.toLowerCase();
const sameGithubRepository = (left, right) => canonicalGithubRepository(left) === canonicalGithubRepository(right);
const githubIssueUrl = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/issues\/([1-9]\d*)$/i;
const githubClosingDirective = /\b(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\b[\s:,-]*(?:#\d+|https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/\d+|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+)\b/i;
const assertTask = (task) => {
  if (!isPlainObject(task) || Object.keys(task).some((key) => !allowedTaskKeys.has(key))) fail('Invalid task JSON');
  if (typeof task.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(task.id) || typeof task.title !== 'string' || !task.title) fail('Invalid task JSON');
  if (typeof task.body !== 'string' || !task.body || typeof task.sourceUrl !== 'string') fail('Invalid task JSON');
  if (githubClosingDirective.test(task.body)) fail('Task body must not contain GitHub issue closing directives');
  if (!Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length === 0 || task.acceptanceCriteria.some((criterion) => typeof criterion !== 'string' || !criterion)) fail('Invalid task JSON');
  if (task.sourceIssue !== undefined) {
    const issue = task.sourceIssue;
    if (!isPlainObject(issue)
      || Object.keys(issue).length !== 4
      || Object.keys(issue).some((key) => !['provider', 'repository', 'number', 'closeOnMerge'].includes(key))
      || issue.provider !== 'github'
      || typeof issue.repository !== 'string' || !githubRepositoryPattern.test(issue.repository)
      || !Number.isInteger(issue.number) || issue.number < 1
      || typeof issue.closeOnMerge !== 'boolean') fail('Invalid task sourceIssue');
    issue.repository = canonicalGithubRepository(issue.repository);
    if (issue.closeOnMerge) {
      const url = githubIssueUrl.exec(task.sourceUrl);
      if (!url || !sameGithubRepository(issue.repository, `${url[1]}/${url[2]}`) || issue.number !== Number(url[3])) fail('sourceUrl must match closing sourceIssue');
    }
  }
  if (task.allowedPaths !== undefined) {
    if (!Array.isArray(task.allowedPaths) || task.allowedPaths.length === 0 || new Set(task.allowedPaths).size !== task.allowedPaths.length) fail('Invalid task JSON');
    task.allowedPaths = task.allowedPaths.map((path) => safeRelativePath(path, 'allowed path'));
  }
};
const githubRepository = (remoteUrl) => {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(remoteUrl);
  if (!match) fail('Pull-request remote must be a GitHub repository');
  return canonicalGithubRepository(`${match[1]}/${match[2]}`);
};
const remoteUrls = (repo, remote, push) => {
  const result = run(repo, 'git', ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', remote]);
  if (result.code !== 0) fail(`Unable to inspect pull-request ${push ? 'push ' : ''}remote`);
  const urls = [...new Set(result.stdout.split('\n').map((url) => url.trim()).filter(Boolean))];
  if (urls.length !== 1) fail(`Pull-request ${push ? 'push ' : ''}remote must have exactly one URL`);
  return urls[0];
};
const publicationDestination = (repo, remote, expectedRepository) => {
  const fetchUrl = remoteUrls(repo, remote, false);
  const pushUrl = remoteUrls(repo, remote, true);
  const repository = githubRepository(fetchUrl);
  if (!sameGithubRepository(githubRepository(pushUrl), repository) || (expectedRepository && !sameGithubRepository(repository, expectedRepository))) fail('Pull-request remote URLs do not identify the expected GitHub repository');
  return { repository, pushUrl };
};
const remoteRefSha = (repo, remote, branch, label) => {
  const result = run(repo, 'git', ['ls-remote', '--exit-code', remote, `refs/heads/${branch}`]);
  if (result.code !== 0) fail(`Remote ${label} branch does not exist`);
  const line = result.stdout.split('\n').find((entry) => entry.endsWith(`\trefs/heads/${branch}`));
  if (!line) fail(`Remote ${label} branch does not exist`);
  return line.split('\t')[0];
};
const preflightPublication = (repo, config, task, baseCommit) => {
  if (config.finalAction !== 'pull-request') return undefined;
  const { remote, baseBranch } = config.pullRequest;
  if (run(repo, 'git', ['check-ref-format', '--branch', baseBranch]).code !== 0) fail('Invalid pull-request base branch');
  const destination = publicationDestination(repo, remote);
  if (task.sourceIssue?.closeOnMerge && !sameGithubRepository(task.sourceIssue.repository, destination.repository)) fail('Closing source issue must belong to the pull-request repository');
  const auth = run(repo, 'gh', ['auth', 'status', '--hostname', 'github.com']);
  if (auth.code !== 0) fail('GitHub CLI authentication is required');
  const permission = run(repo, 'gh', ['api', `repos/${destination.repository}`, '--jq', '.permissions.push']);
  if (permission.code !== 0 || permission.stdout.trim() !== 'true') fail('GitHub push permission is required');
  const baseStartCommit = remoteRefSha(repo, destination.pushUrl, baseBranch, 'base');
  if (baseCommit !== baseStartCommit) fail('Local HEAD must match the remote base branch');
  return { provider: 'github', remote, repository: destination.repository, pushUrl: destination.pushUrl, baseBranch, baseStartCommit };
};
const ghJson = (repo, argsForGh) => {
  const result = run(repo, 'gh', argsForGh);
  if (result.code !== 0) fail(result.stderr.trim() || `gh ${argsForGh.join(' ')} failed`);
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail('GitHub CLI returned invalid JSON');
  }
};
const output = (state) => ({
  branch: state.branch,
  candidateCommit: state.candidateCommit,
  ...(state.published ? { pullRequest: { number: state.published.number, url: state.published.url } } : {}),
});
const removeWorktree = (repo, state) => {
  if (!existsSync(state.worktree)) return;
  const removed = run(repo, 'git', ['worktree', 'remove', state.worktree]);
  if (removed.code !== 0) fail(removed.stderr.trim() || 'Unable to remove worktree');
};
const assertPublishedCandidate = (repo, state) => {
  if (existsSync(state.worktree)) {
    const candidate = assertCandidate(repo, state);
    if (candidate.head !== state.candidateCommit) fail('Candidate SHA changed after publication');
    return;
  }
  const branch = run(repo, 'git', ['rev-parse', `refs/heads/${state.branch}`]);
  if (branch.code !== 0 || branch.stdout.trim() !== state.candidateCommit) fail('Published candidate branch does not match attested SHA');
};
const prFields = 'number,url,body,state,isCrossRepository,headRefName,headRefOid,baseRefName,baseRefOid';
const assertPullRequest = (repo, publication, state, baseSha, locator) => {
  const pr = ghJson(repo, ['pr', 'view', String(locator), '--repo', publication.repository, '--json', prFields]);
  if (!isPlainObject(pr) || !Number.isInteger(pr.number) || typeof pr.url !== 'string' || typeof pr.body !== 'string'
    || pr.state !== 'OPEN' || pr.isCrossRepository !== false
    || pr.headRefName !== state.branch || pr.headRefOid !== state.candidateCommit
    || pr.baseRefName !== publication.baseBranch || pr.baseRefOid !== baseSha
    || pr.body !== pullRequestBody(state.task)) fail('GitHub pull request does not match attested candidate, base, and body');
  return pr;
};
const verifiedDestination = (repo, publication) => publicationDestination(repo, publication.remote, publication.repository);
const assertPublishedPublication = (repo, state) => {
  const publication = state.published;
  const destination = verifiedDestination(repo, publication);
  if (remoteRefSha(repo, destination.pushUrl, state.branch, 'candidate') !== state.candidateCommit) fail('Remote candidate branch conflicts with attested SHA');
  const baseSha = remoteRefSha(repo, destination.pushUrl, publication.baseBranch, 'base');
  const pr = assertPullRequest(repo, publication, state, baseSha, publication.number);
  if (pr.url !== publication.url) fail('Published pull request URL does not match recorded state');
};
const pullRequestBody = (task) => task.sourceIssue?.closeOnMerge ? `${task.body}\n\nCloses #${task.sourceIssue.number}` : task.body;
const publishPullRequest = (repo, state) => {
  const publication = state.publication;
  const destination = verifiedDestination(repo, publication);
  const remoteRef = `refs/heads/${state.branch}`;
  const remoteCandidate = run(repo, 'git', ['ls-remote', '--exit-code', destination.pushUrl, remoteRef]);
  if (remoteCandidate.code === 0) {
    const line = remoteCandidate.stdout.split('\n').find((entry) => entry.endsWith(`\t${remoteRef}`));
    if (!line || line.split('\t')[0] !== state.candidateCommit) fail('Remote candidate branch conflicts with attested SHA');
  } else {
    if (remoteCandidate.code !== 2) fail(remoteCandidate.stderr.trim() || 'Unable to inspect remote candidate branch');
    const pushed = run(repo, 'git', ['push', destination.pushUrl, `${state.candidateCommit}:${remoteRef}`]);
    if (pushed.code !== 0) fail(pushed.stderr.trim() || 'Unable to push attested candidate SHA');
  }
  const baseSha = remoteRefSha(repo, destination.pushUrl, publication.baseBranch, 'base');
  const all = ghJson(repo, ['pr', 'list', '--repo', publication.repository, '--state', 'all', '--head', state.branch, '--base', publication.baseBranch, '--json', prFields]);
  if (!Array.isArray(all)) fail('GitHub CLI returned invalid PR list');
  const related = all.filter((pr) => isPlainObject(pr) && pr.isCrossRepository === false && pr.headRefName === state.branch && pr.baseRefName === publication.baseBranch);
  const exact = related.find((pr) => pr.headRefOid === state.candidateCommit);
  if (exact && exact.state !== 'OPEN') fail(`Matching pull request is ${exact.state}: ${exact.url}`);
  if (!exact && related.length > 0) fail('Existing pull request does not match attested candidate SHA');
  let pr;
  if (exact) {
    pr = assertPullRequest(repo, publication, state, baseSha, exact.number);
  } else {
    const created = run(repo, 'gh', ['pr', 'create', '--repo', publication.repository, '--head', state.branch, '--base', publication.baseBranch, '--title', state.task.title, '--body', pullRequestBody(state.task)]);
    if (created.code !== 0) fail(created.stderr.trim() || 'Unable to create pull request');
    const locator = created.stdout.trim().match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/)?.[0];
    if (!locator) fail('GitHub CLI did not return a pull request URL');
    pr = assertPullRequest(repo, publication, state, baseSha, locator);
  }
  return { ...publication, pushUrl: destination.pushUrl, branch: state.branch, candidateCommit: state.candidateCommit, number: pr.number, url: pr.url };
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
  const publication = preflightPublication(repo, config, task, baseCommit);
  const token = randomBytes(18).toString('hex');
  const worktree = join(dirname(repo), `${basename(repo)}-loop-${token.slice(0, 8)}`);
  const branch = `${config.branchPrefix}${task.id}`;
  if (run(repo, 'git', ['check-ref-format', '--branch', branch]).code !== 0) fail(`Invalid branch name: ${branch}`);
  if (run(repo, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0) fail(`Branch already exists: ${branch}`);
  const runDir = join(runtimeRoot(repo), token); mkdirSync(join(runDir, 'trusted'), { recursive: true });
  for (const source of [configPath, config.prepare, config.validate]) {
    const content = gitFile(repo, baseCommit, source);
    writeFileSync(join(runDir, 'trusted', basename(source)), content);
  }
  const taskPath = join(runDir, 'task.json');
  writeJson(taskPath, task);
  const prepare = join(runDir, 'trusted', basename(config.prepare));
  const validator = join(runDir, 'trusted', basename(config.validate));
  const state = {
    token, repo, baseCommit, branch, worktree, runDir, config, task, publication,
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
  if (state.finalized) {
    console.log(JSON.stringify(output(state)));
  } else if (state.published) {
    assertPublishedCandidate(repo, state);
    assertPublishedPublication(repo, state);
    removeWorktree(repo, state);
    state.finalized = true; state.status = 'finalized'; writeJson(file, state);
    console.log(JSON.stringify(output(state)));
  } else {
    const evidenceFile = join(state.runDir, 'evidence.json');
    const evidenceText = readFileSync(evidenceFile, 'utf8');
    const evidence = JSON.parse(evidenceText);
    const attestation = readJson(join(state.runDir, 'attestation.json'));
    if (!evidence.passed || evidence.token !== token || evidence.candidateCommit !== state.candidateCommit || evidence.validatorHash !== state.trusted.validate || evidence.taskHash !== state.trusted.task) fail('Run is not eligible for PASS');
    if (attestation.verdict !== 'PASS' || attestation.candidateCommit !== state.candidateCommit || attestation.evidenceHash !== hash(evidenceText)) fail('Checker attestation does not match evidence');
    const finalCandidate = assertCandidate(repo, state);
    if (finalCandidate.head !== state.candidateCommit) fail('Candidate SHA changed after validation');
    if (state.config.finalAction === 'pull-request') {
      state.published = publishPullRequest(repo, state);
      state.status = 'published'; writeJson(file, state);
      assertPublishedCandidate(repo, state);
      assertPublishedPublication(repo, state);
    }
    removeWorktree(repo, state);
    state.finalized = true; state.status = 'finalized'; writeJson(file, state);
    console.log(JSON.stringify(output(state)));
  }
} else if (command === 'status') {
  const repo = resolve(value('--repo') ?? process.cwd()); const token = value('--token') ?? fail('Missing --token');
  console.log(JSON.stringify(getState(repo, token).state));
} else fail('Usage: loopctl <init|candidate|validate|finalize|status>');
