#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

const GENERATED_PATHS = [
  '.omp/engineering-loop.json',
  '.omp/AGENTS.md',
  'scripts/loop-prepare.sh',
  'scripts/loop-validate.sh',
];
const SCRIPT_PATHS = new Set(['scripts/loop-prepare.sh', 'scripts/loop-validate.sh']);
const TYPES = new Set(['flutter', 'node', 'python', 'rust']);
const LOCKFILES = [
  ['package-lock.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
];
const PROJECT_METADATA = [
  'pubspec.yaml',
  'pubspec.lock',
  'package.json',
  ...LOCKFILES.map(([file]) => file),
  'pyproject.toml',
  'requirements.txt',
  'ruff.toml',
  '.ruff.toml',
  'uv.lock',
  'poetry.lock',
  'Cargo.toml',
  'Cargo.lock',
];
let temporaryFileSequence = 0;

class CliError extends Error {}

function fail(message) {
  throw new CliError(message);
}

function command(cwd, program, args, env) {
  const result = spawnSync(program, args, { cwd, encoding: 'utf8', env });
  return {
    code: result.error ? 1 : (result.status ?? 1),
    stdout: result.stdout ?? '',
    stderr: result.error?.message ?? result.stderr ?? '',
  };
}

function parseArgs(argv) {
  const options = { force: false, baseline: true, dryRun: false, reportOnly: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--force' || argument === '--no-baseline' || argument === '--dry-run' || argument === '--report-only') {
      const key = argument === '--force' ? 'force' : argument === '--no-baseline' ? 'baseline' : argument === '--dry-run' ? 'dryRun' : 'reportOnly';
      if (options[key] !== (key === 'baseline')) fail(`Duplicate option: ${argument}`);
      options[key] = key === 'baseline' ? false : true;
      continue;
    }
    if (argument !== '--repo' && argument !== '--type' && argument !== '--base-branch' && argument !== '--remote') fail(`Unknown argument: ${argument}`);
    const optionValue = argv[index + 1];
    if (!optionValue || optionValue.startsWith('--')) fail(`Missing value for ${argument}`);
    const key = argument === '--base-branch' ? 'baseBranch' : argument.slice(2);
    if (options[key] !== undefined) fail(`Duplicate option: ${argument}`);
    options[key] = optionValue;
    index += 1;
  }
  if (!options.repo) fail('Missing required option: --repo');
  if (options.type && !TYPES.has(options.type)) fail(`Invalid project type: ${options.type}`);
  if (options.reportOnly && (options.baseBranch || options.remote)) fail('--report-only cannot be combined with publication options');
  return options;
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    fail(`Unable to read ${file}: ${error.message}`);
  }
}

function lstatOrNull(file) {
  try {
    return lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    fail(`Unable to inspect ${file}: ${error.message}`);
  }
}

function projectFileExists(repo, relativePath) {
  const info = lstatOrNull(join(repo, relativePath));
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink()) fail(`Unsafe project metadata: ${relativePath}`);
  return true;
}

function assertSafeProjectMetadata(repo) {
  for (const relativePath of PROJECT_METADATA) projectFileExists(repo, relativePath);
}

function readPackageJson(repo) {
  try {
    const value = JSON.parse(readText(join(repo, 'package.json')));
    if (!value || Array.isArray(value) || typeof value !== 'object') fail('package.json must contain an object');
    return value;
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail(`Invalid package.json: ${error.message}`);
  }
}

function detectedTypes(repo) {
  const types = [];
  if (projectFileExists(repo, 'pubspec.yaml')) types.push('flutter');
  if (projectFileExists(repo, 'package.json')) types.push('node');
  if (projectFileExists(repo, 'pyproject.toml') || projectFileExists(repo, 'requirements.txt')) types.push('python');
  if (projectFileExists(repo, 'Cargo.toml')) types.push('rust');
  return types;
}

function selectType(repo, explicitType) {
  const found = detectedTypes(repo);
  if (explicitType) {
    if (!found.includes(explicitType)) fail(`Explicit project type does not match detected markers: ${explicitType}`);
    return explicitType;
  }
  if (found.length === 0) fail('Unable to detect project type; pass --type');
  if (found.length > 1) fail(`Ambiguous project type (${found.join(', ')}); pass --type`);
  return found[0];
}

function nodeDetails(repo) {
  const locks = LOCKFILES.filter(([file]) => projectFileExists(repo, file));
  if (locks.length === 0) fail('Node projects require exactly one supported lockfile');
  if (locks.length > 1) fail(`Node projects have multiple lockfiles: ${locks.map(([file]) => file).join(', ')}`);
  const packageJson = readPackageJson(repo);
  const scripts = packageJson.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) fail('Node projects require a test or build script');
  const hasTest = typeof scripts.test === 'string' && scripts.test.trim() !== '';
  const hasBuild = typeof scripts.build === 'string' && scripts.build.trim() !== '';
  if (!hasTest && !hasBuild) fail('Node projects require a test or build script');
  return { manager: locks[0][1], hasTest, hasBuild };
}

function pythonDetails(repo) {
  const hasPyproject = projectFileExists(repo, 'pyproject.toml');
  const pyproject = hasPyproject ? readText(join(repo, 'pyproject.toml')) : '';
  const ruff = projectFileExists(repo, 'ruff.toml') || projectFileExists(repo, '.ruff.toml') || /\[tool\.ruff(?:[.\]])/.test(pyproject);
  if (projectFileExists(repo, 'uv.lock')) return { installer: 'uv', ruff };
  if (projectFileExists(repo, 'poetry.lock')) return { installer: 'poetry', ruff };
  if (projectFileExists(repo, 'requirements.txt')) return { installer: 'requirements', ruff };
  return { installer: 'editable', ruff };
}

function bashScript(commands, requiresTaskFile = false) {
  const taskGuard = requiresTaskFile
    ? 'task_file="${2:-}"\nif [ -z "$task_file" ] || [ ! -f "$task_file" ]; then failures+=("task-file"); fi\n'
    : '';
  const body = commands.map(({ label, argv }) => `run ${shellQuote(label)} ${argv.map(shellQuote).join(' ')}`).join('\n');
  return `#!/usr/bin/env bash
set -u
worktree="\${1:-}"
failures=()
if [ -z "$worktree" ] || [ ! -d "$worktree" ]; then
  failures+=("worktree")
fi
${taskGuard}run() {
  local label="$1"
  shift
  if ! (cd "$worktree" && "$@"); then
    failures+=("$label")
  fi
}
${body}
if [ "\${#failures[@]}" -eq 0 ]; then
  printf 'VALIDATION_RESULT: PASS\\n'
  printf 'FAILURES: none\\n'
  exit 0
fi
printf 'VALIDATION_RESULT: FAIL\\n'
printf 'FAILURES: %s\\n' "$(IFS=,; echo "\${failures[*]}")"
exit 1
`;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

function publicationConfig(repo, options) {
  if (options.reportOnly) return { finalAction: 'report' };
  const remote = options.remote ?? 'origin';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) fail('Invalid remote name');
  let baseBranch = options.baseBranch;
  if (!baseBranch) {
    const remoteHead = command(repo, 'git', ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
    if (remoteHead.code !== 0 || !remoteHead.stdout.trim().startsWith(`${remote}/`)) fail(`Unable to determine ${remote}/HEAD; pass --base-branch`);
    baseBranch = remoteHead.stdout.trim().slice(remote.length + 1);
  }
  if (!baseBranch || command(repo, 'git', ['check-ref-format', '--branch', baseBranch]).code !== 0) fail('Invalid base branch');
  const remoteBase = command(repo, 'git', ['ls-remote', '--exit-code', remote, `refs/heads/${baseBranch}`]);
  if (remoteBase.code !== 0) fail(`Remote base branch does not exist: ${remote}/${baseBranch}`);
  return {
    finalAction: 'pull-request',
    pullRequest: { provider: 'github', remote, baseBranch },
  };
}

function templates(repo, type, publication) {
  let prepareCommands;
  let validateCommands;
  if (type === 'flutter') {
    const lockFlag = projectFileExists(repo, 'pubspec.lock') ? ['--enforce-lockfile'] : [];
    prepareCommands = [{ label: 'flutter-pub-get', argv: ['flutter', 'pub', 'get', ...lockFlag] }];
    validateCommands = [
      { label: 'flutter-analyze', argv: ['flutter', 'analyze'] },
      { label: 'flutter-test', argv: ['flutter', 'test'] },
    ];
  } else if (type === 'node') {
    const details = nodeDetails(repo);
    const setup = {
      npm: ['npm', 'ci'],
      pnpm: ['pnpm', 'install', '--frozen-lockfile'],
      yarn: ['yarn', 'install', '--frozen-lockfile'],
      bun: ['bun', 'install', '--frozen-lockfile'],
    }[details.manager];
    const runner = details.manager === 'npm' ? 'npm' : details.manager;
    prepareCommands = [{ label: `${details.manager}-install`, argv: setup }];
    validateCommands = [];
    if (details.hasTest) validateCommands.push({ label: `${details.manager}-test`, argv: details.manager === 'bun' ? ['bun', 'run', 'test'] : [runner, 'test'] });
    if (details.hasBuild) validateCommands.push({ label: `${details.manager}-build`, argv: [runner, 'run', 'build'] });
  } else if (type === 'python') {
    const details = pythonDetails(repo);
    const venvPython = '.omp/runtime/venv/bin/python';
    const setup = {
      uv: ['env', 'UV_PROJECT_ENVIRONMENT=.omp/runtime/venv', 'uv', 'sync', '--frozen'],
      poetry: ['env', 'POETRY_VIRTUALENVS_PATH=.omp/runtime/poetry-venvs', 'poetry', 'install', '--no-interaction'],
      requirements: ['python3', '-m', 'venv', '.omp/runtime/venv'],
      editable: ['python3', '-m', 'venv', '.omp/runtime/venv'],
    }[details.installer];
    prepareCommands = [{ label: `python-${details.installer}`, argv: setup }];
    if (details.installer === 'requirements') prepareCommands.push({ label: 'python-requirements', argv: [venvPython, '-m', 'pip', 'install', '-r', 'requirements.txt'] });
    if (details.installer === 'editable') prepareCommands.push({ label: 'python-editable', argv: [venvPython, '-m', 'pip', 'install', '-e', '.'] });
    const runner = details.installer === 'uv'
      ? ['env', 'UV_PROJECT_ENVIRONMENT=.omp/runtime/venv', 'uv', 'run', 'python']
      : details.installer === 'poetry'
        ? ['env', 'POETRY_VIRTUALENVS_PATH=.omp/runtime/poetry-venvs', 'poetry', 'run', 'python']
        : [venvPython];
    validateCommands = [{ label: 'pytest', argv: [...runner, '-m', 'pytest'] }];
    if (details.ruff) validateCommands.push({ label: 'ruff', argv: [...runner, '-m', 'ruff', 'check', '.'] });
  } else {
    const locked = projectFileExists(repo, 'Cargo.lock') ? ['--locked'] : [];
    prepareCommands = [{ label: 'cargo-fetch', argv: ['cargo', 'fetch', ...locked] }];
    validateCommands = [
      { label: 'cargo-test', argv: ['cargo', 'test'] },
      { label: 'cargo-check', argv: ['cargo', 'check'] },
    ];
  }

  const config = {
    schemaVersion: 1,
    projectRoot: '.',
    branchPrefix: 'agent/',
    prepare: 'scripts/loop-prepare.sh',
    validate: 'scripts/loop-validate.sh',
    protectedPaths: ['.omp/engineering-loop.json', 'scripts/loop-prepare.sh', 'scripts/loop-validate.sh'],
    ...publication,
  };
  const agents = `# Engineering Loop Project Instructions

Project adapter type: \`${type}\`.

## Required workflow

- Run \`scripts/loop-prepare.sh <worktree>\` only in the isolated candidate worktree before making changes.
- Run the project checks relevant to the task, then commit the completed candidate.
- Treat \`.omp/engineering-loop.json\`, \`scripts/loop-prepare.sh\`, and \`scripts/loop-validate.sh\` as protected policy.
- The Checker uses only \`loop_validate\` and must report validator output verbatim.
- Maker and Checker must not publish, create PRs, update issues, or modify the parent checkout.
- After Checker PASS, only the orchestrator's \`finalize\` publishes the attested candidate; it never merges a PR or alters issues.

Review and extend these instructions with project-specific conventions before merging the bootstrap change.
`;
  return new Map([
    ['.omp/engineering-loop.json', `${JSON.stringify(config, null, 2)}\n`],
    ['.omp/AGENTS.md', agents],
    ['scripts/loop-prepare.sh', bashScript(prepareCommands)],
    ['scripts/loop-validate.sh', bashScript(validateCommands, true)],
  ]);
}

function assertRepository(requestedRepo) {
  const requested = resolve(requestedRepo);
  const requestedInfo = lstatOrNull(requested);
  if (!requestedInfo) fail(`Repository is not a directory: ${requested}`);
  if (requestedInfo.isSymbolicLink()) fail(`Repository path must be canonical: ${requested}`);
  if (!requestedInfo.isDirectory()) fail(`Repository is not a directory: ${requested}`);
  let repo;
  try {
    repo = realpathSync(requested);
  } catch (error) {
    fail(`Unable to resolve repository: ${error.message}`);
  }
  if (repo !== requested) fail(`Repository path must be canonical: ${requested}`);
  const git = command(repo, 'git', ['rev-parse', '--show-toplevel']);
  if (git.code !== 0) fail(`Not a Git worktree: ${repo}`);
  let topLevel;
  try {
    topLevel = realpathSync(resolve(repo, git.stdout.trim()));
  } catch {
    fail(`Not a Git worktree: ${repo}`);
  }
  if (topLevel !== repo) fail(`Repository must be the Git worktree toplevel: ${repo}`);
  const dirty = command(repo, 'git', ['status', '--porcelain=v1', '--untracked-files=all']);
  if (dirty.code !== 0) fail(dirty.stderr.trim() || 'Unable to inspect Git worktree');
  if (dirty.stdout.trim()) fail('Repository must be a clean Git worktree before bootstrap');
  return repo;
}

function pathParts(relativePath) {
  if (!relativePath || relativePath.startsWith('..') || relativePath.includes(`${sep}..${sep}`) || relativePath === '..') fail(`Unsafe generated path: ${relativePath}`);
  return relativePath.split(sep);
}

function assertSafeDirectory(repo, relativeDirectory) {
  let current = repo;
  for (const part of pathParts(relativeDirectory)) {
    if (part === '.') continue;
    current = join(current, part);
    const info = lstatOrNull(current);
    if (info && (!info.isDirectory() || info.isSymbolicLink())) fail(`Unsafe path component: ${relative(repo, current)}`);
  }
}

function ensureSafeDirectory(repo, relativeDirectory, createdDirectories = []) {
  let current = repo;
  for (const part of pathParts(relativeDirectory)) {
    if (part === '.') continue;
    current = join(current, part);
    const info = lstatOrNull(current);
    if (!info) {
      mkdirSync(current);
      createdDirectories.push(current);
      continue;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) fail(`Unsafe path component: ${relative(repo, current)}`);
  }
}

function inspectSafeFile(repo, relativePath) {
  const target = join(repo, relativePath);
  if (relative(repo, target).startsWith('..')) fail(`Unsafe generated path: ${relativePath}`);
  assertSafeDirectory(repo, dirname(relativePath));
  const info = lstatOrNull(target);
  if (info && (!info.isFile() || info.isSymbolicLink())) fail(`Unsafe generated destination: ${relativePath}`);
  return { target, info };
}

function fileMatches(file, expected, isScript) {
  try {
    const info = lstatOrNull(file);
    if (!info || !info.isFile() || info.isSymbolicLink() || readText(file) !== expected) return false;
    return !isScript || (statSync(file).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function uniqueBackup(repo, relativePath) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
  let candidate = `${relativePath}.backup.${stamp}`;
  let sequence = 1;
  while (lstatOrNull(join(repo, candidate))) {
    candidate = `${relativePath}.backup.${stamp}.${sequence}`;
    sequence += 1;
  }
  return candidate;
}

function gitignorePlan(repo) {
  const { target, info } = inspectSafeFile(repo, '.gitignore');
  if (!info) return { file: target, content: '.omp/runtime/\n', update: true };
  const content = readText(target);
  const hasEntry = content.split(/\r?\n/).some((line) => line === '.omp/runtime/');
  if (hasEntry) return { file: target, content, update: false };
  return { file: target, content: `${content}${content.endsWith('\n') || content.length === 0 ? '' : '\n'}.omp/runtime/\n`, update: true };
}

function preflight(repo, files, force) {
  const create = [];
  const unchanged = [];
  const replace = [];
  for (const [relativePath, content] of files) {
    const { target, info } = inspectSafeFile(repo, relativePath);
    if (!info) create.push(relativePath);
    else if (fileMatches(target, content, SCRIPT_PATHS.has(relativePath))) unchanged.push(relativePath);
    else if (force) replace.push(relativePath);
    else fail(`Refusing to overwrite generated file without --force: ${relativePath}`);
  }
  return { create, unchanged, replace };
}

function atomicWrite(repo, relativePath, content, mode, createdDirectories) {
  const { target } = inspectSafeFile(repo, relativePath);
  ensureSafeDirectory(repo, dirname(relativePath), createdDirectories);
  const temp = join(dirname(target), `.${relativePath.split(sep).at(-1)}.bootstrap-${process.pid}-${temporaryFileSequence += 1}`);
  try {
    writeFileSync(temp, content, { mode, flag: 'wx' });
    renameSync(temp, target);
    if (mode !== undefined) chmodSync(target, mode);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function rollback(repo, snapshots, createdDirectories) {
  for (const snapshot of [...snapshots].reverse()) {
    try {
      if (snapshot.exists) atomicWrite(repo, snapshot.relativePath, snapshot.content, snapshot.mode, []);
      else rmSync(join(repo, snapshot.relativePath), { force: true });
    } catch {
      // Preserve the primary failure; rollback is best effort after atomic writes.
    }
  }
  for (const directory of [...createdDirectories].reverse()) {
    try {
      rmdirSync(directory);
    } catch {
      // A pre-existing or non-empty directory must remain untouched.
    }
  }
}

function writeGenerated(repo, files, plan, ignore) {
  const changes = [
    ...plan.replace.map((relativePath) => ({ relativePath, content: files.get(relativePath), mode: SCRIPT_PATHS.has(relativePath) ? 0o755 : undefined, backup: true })),
    ...plan.create.map((relativePath) => ({ relativePath, content: files.get(relativePath), mode: SCRIPT_PATHS.has(relativePath) ? 0o755 : undefined })),
  ];
  if (ignore.update) changes.push({ relativePath: '.gitignore', content: ignore.content });
  const snapshots = [];
  const createdDirectories = [];
  const backups = [];
  try {
    for (const change of changes) {
      const { target, info } = inspectSafeFile(repo, change.relativePath);
      snapshots.push({
        relativePath: change.relativePath,
        exists: Boolean(info),
        content: info ? readFileSync(target) : Buffer.alloc(0),
        mode: info ? statSync(target).mode & 0o777 : undefined,
      });
    }
    for (const change of changes.filter(({ backup }) => backup)) {
      const original = snapshots.find((snapshot) => snapshot.relativePath === change.relativePath);
      const backup = uniqueBackup(repo, change.relativePath);
      snapshots.push({ relativePath: backup, exists: false, content: Buffer.alloc(0), mode: undefined });
      atomicWrite(repo, backup, original.content, original.mode, createdDirectories);
      backups.push(backup);
    }
    for (const change of changes) atomicWrite(repo, change.relativePath, change.content, change.mode, createdDirectories);
    return backups;
  } catch (error) {
    rollback(repo, snapshots, createdDirectories);
    fail(`Unable to write generated files transactionally: ${error.message}`);
  }
}

function populateBaselineWorktree(worktree, files, ignore) {
  const plan = { create: [...files.keys()], replace: [] };
  writeGenerated(worktree, files, plan, { ...ignore, update: true, content: ignore.content });
}

function baselineFilesUnchanged(worktree, files, ignore) {
  for (const [relativePath, content] of files) {
    const current = readFileSync(join(worktree, relativePath));
    if (!current.equals(Buffer.from(content))) return false;
  }
  return readFileSync(join(worktree, '.gitignore')).equals(Buffer.from(ignore.content));
}

function runBaseline(repo, files, ignore, env) {
  const taskDirectory = mkdtempSync(join(tmpdir(), 'engineering-loop-bootstrap-task-'));
  const worktree = mkdtempSync(join(tmpdir(), 'engineering-loop-bootstrap-worktree-'));
  rmSync(worktree, { recursive: true, force: true });
  const taskFile = join(taskDirectory, 'bootstrap-task.json');
  writeFileSync(taskFile, `${JSON.stringify({
    id: 'bootstrap',
    title: 'Bootstrap validation',
    body: 'Verify generated project adapters.',
    acceptanceCriteria: ['Generated adapter scripts execute.'],
    sourceUrl: 'bootstrap://local',
  })}\n`);
  const skippedStatus = (message) => ({ code: null, stdout: '', stderr: message });
  let added = false;
  let prepare = skippedStatus('Skipped because baseline worktree setup failed');
  let validate = skippedStatus('Skipped because prepare failed');
  let statusBefore = skippedStatus('Skipped because baseline worktree setup failed');
  let statusAfter = skippedStatus('Skipped because baseline worktree setup failed');
  let generatedFilesUnchanged = false;
  let setupError = '';
  let cleanupError = '';
  try {
    const addedWorktree = command(repo, 'git', ['worktree', 'add', '--detach', worktree, 'HEAD'], env);
    if (addedWorktree.code !== 0) {
      setupError = addedWorktree.stderr.trim() || 'Unable to create detached baseline worktree';
    } else {
      added = true;
      populateBaselineWorktree(worktree, files, ignore);
      statusBefore = command(worktree, 'git', ['status', '--porcelain=v1', '--untracked-files=all'], env);
      if (statusBefore.code !== 0) {
        setupError = statusBefore.stderr.trim() || 'Unable to capture baseline worktree status';
      } else {
        prepare = command(worktree, 'bash', [join(worktree, 'scripts/loop-prepare.sh'), worktree], env);
        validate = prepare.code === 0
          ? command(worktree, 'bash', [join(worktree, 'scripts/loop-validate.sh'), worktree, taskFile], env)
          : validate;
        statusAfter = command(worktree, 'git', ['status', '--porcelain=v1', '--untracked-files=all'], env);
        generatedFilesUnchanged = statusAfter.code === 0 && baselineFilesUnchanged(worktree, files, ignore);
      }
    }
  } catch (error) {
    setupError = error.message;
  } finally {
    if (added) {
      const removed = command(repo, 'git', ['worktree', 'remove', '--force', worktree], env);
      if (removed.code !== 0) cleanupError = removed.stderr.trim() || 'Unable to remove detached baseline worktree';
    }
    rmSync(worktree, { recursive: true, force: true });
    rmSync(taskDirectory, { recursive: true, force: true });
  }
  const statusUnchanged = statusBefore.code === 0
    && statusAfter.code === 0
    && statusBefore.stdout === statusAfter.stdout
    && generatedFilesUnchanged;
  return {
    passed: !setupError && !cleanupError && prepare.code === 0 && validate.code === 0 && statusUnchanged,
    prepare,
    validate,
    worktreeStatus: {
      before: statusBefore,
      after: statusAfter,
      unchanged: statusUnchanged,
      generatedFilesUnchanged,
    },
    ...(setupError ? { setupError } : {}),
    ...(cleanupError ? { cleanupError } : {}),
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repo = assertRepository(options.repo);
  assertSafeProjectMetadata(repo);
  const type = selectType(repo, options.type);
  const publication = publicationConfig(repo, options);
  const files = templates(repo, type, publication);
  const plan = preflight(repo, files, options.force);
  const ignore = gitignorePlan(repo);
  const result = {
    repo,
    type,
    dryRun: options.dryRun,
    created: plan.create,
    unchanged: plan.unchanged,
    replaced: plan.replace,
    backups: [],
    gitignoreUpdated: ignore.update,
    baseline: null,
  };
  if (options.dryRun) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  result.backups = writeGenerated(repo, files, plan, ignore);
  if (options.baseline) {
    result.baseline = runBaseline(repo, files, ignore, process.env);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.baseline.passed ? 0 : 2;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof CliError ? error.message : error.stack || String(error));
  process.exitCode = 1;
}
