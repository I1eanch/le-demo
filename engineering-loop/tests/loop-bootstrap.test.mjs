import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const cli = resolve('engineering-loop/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs');

function command(cwd, program, args, env) {
  return spawnSync(program, args, { cwd, encoding: 'utf8', env });
}

function git(repo, ...args) {
  const result = command(repo, 'git', args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(repo, message = 'fixture') {
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', message);
}

function createRepo(files = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'loop-bootstrap-'));
  for (const [file, content] of Object.entries(files)) {
    const target = join(repo, file);
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'loop@example.test');
  git(repo, 'config', 'user.name', 'Loop Test');
  commit(repo);
  const remote = `${repo}-remote`;
  git(repo, 'init', '--bare', '-q', remote);
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/bootstrap-base');
  return repo;
}

function nodeFiles({ testScript = true, buildScript = false } = {}) {
  const scripts = {};
  if (testScript) scripts.test = 'echo test';
  if (buildScript) scripts.build = 'echo build';
  return {
    'package.json': `${JSON.stringify({ name: 'fixture', private: true, scripts })}\n`,
    'package-lock.json': '{"lockfileVersion":3}\n',
  };
}

function bootstrap(repo, args = [], env) {
  const hasBaseBranch = args.includes('--base-branch');
  const reportOnly = args.includes('--report-only');
  const publicationArgs = hasBaseBranch || reportOnly ? args : ['--base-branch', 'bootstrap-base', ...args];
  return command(repo, process.execPath, [cli, '--repo', realpathSync(repo), ...publicationArgs], env);
}

function json(result) {
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

function cleanup(repo) {
  rmSync(repo, { recursive: true, force: true });
  rmSync(`${repo}-remote`, { recursive: true, force: true });
}

test('generates a Node adapter with its required contract', () => {
  const repo = createRepo(nodeFiles({ buildScript: true }));
  try {
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(json(result).created, [
      '.omp/engineering-loop.json',
      '.omp/AGENTS.md',
      'scripts/loop-prepare.sh',
      'scripts/loop-validate.sh',
    ]);
    const config = JSON.parse(readFileSync(join(repo, '.omp/engineering-loop.json'), 'utf8'));
    assert.deepEqual(config, {
      schemaVersion: 1,
      projectRoot: '.',
      branchPrefix: 'agent/',
      prepare: 'scripts/loop-prepare.sh',
      validate: 'scripts/loop-validate.sh',
      protectedPaths: ['.omp/engineering-loop.json', 'scripts/loop-prepare.sh', 'scripts/loop-validate.sh'],
      finalAction: 'pull-request',
      pullRequest: { provider: 'github', remote: 'origin', baseBranch: 'bootstrap-base' },
    });
    assert.match(readFileSync(join(repo, 'scripts/loop-prepare.sh'), 'utf8'), /'npm' 'ci'/);
    assert.match(readFileSync(join(repo, 'scripts/loop-validate.sh'), 'utf8'), /'npm' 'run' 'build'/);
    assert.notEqual(readFileSync(join(repo, 'scripts/loop-prepare.sh')).length, 0);
    assert.notEqual(statSync(join(repo, 'scripts/loop-prepare.sh')).mode & 0o111, 0);
    assert.notEqual(statSync(join(repo, 'scripts/loop-validate.sh')).mode & 0o111, 0);
  } finally {
    cleanup(repo);
  }
});

test('supports report-only and explicit publication branch and remote options', () => {
  const reportRepo = createRepo(nodeFiles());
  const publicationRepo = createRepo(nodeFiles());
  try {
    const report = bootstrap(reportRepo, ['--report-only', '--no-baseline']);
    git(publicationRepo, 'remote', 'add', 'upstream', `${publicationRepo}-remote`);
    git(publicationRepo, 'push', '-q', 'upstream', 'HEAD:refs/heads/release/v1');
    assert.equal(report.status, 0, report.stderr);
    assert.equal(JSON.parse(readFileSync(join(reportRepo, '.omp/engineering-loop.json'), 'utf8')).finalAction, 'report');

    const publication = bootstrap(publicationRepo, ['--remote', 'upstream', '--base-branch', 'release/v1', '--no-baseline']);
    assert.equal(publication.status, 0, publication.stderr);
    const config = JSON.parse(readFileSync(join(publicationRepo, '.omp/engineering-loop.json'), 'utf8'));
    assert.deepEqual(config.pullRequest, { provider: 'github', remote: 'upstream', baseBranch: 'release/v1' });
    assert.match(readFileSync(join(publicationRepo, '.omp/AGENTS.md'), 'utf8'), /must not publish/);
    assert.match(readFileSync(join(publicationRepo, '.omp/AGENTS.md'), 'utf8'), /never merges a PR or alters issues/);
  } finally {
    cleanup(reportRepo);
    cleanup(publicationRepo);
  }
});

test('fails closed without a base override or origin HEAD', () => {
  const missing = createRepo(nodeFiles());
  const resolved = createRepo(nodeFiles());
  try {
    const missingResult = command(missing, process.execPath, [cli, '--repo', realpathSync(missing), '--no-baseline']);
    assert.equal(missingResult.status, 1);
    const missingRemoteBase = command(missing, process.execPath, [cli, '--repo', realpathSync(missing), '--base-branch', 'missing', '--no-baseline']);
    assert.equal(missingRemoteBase.status, 1);
    assert.match(missingRemoteBase.stderr, /Remote base branch does not exist/);
    assert.match(missingResult.stderr, /pass --base-branch/);
    assert.equal(existsSync(join(missing, '.omp')), false);

    git(resolved, 'push', '-q', 'origin', 'HEAD:refs/heads/release');
    git(resolved, 'update-ref', 'refs/remotes/origin/release', 'HEAD');
    git(resolved, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release');
    const resolvedResult = command(resolved, process.execPath, [cli, '--repo', realpathSync(resolved), '--no-baseline']);
    assert.equal(resolvedResult.status, 0, resolvedResult.stderr);
    const config = JSON.parse(readFileSync(join(resolved, '.omp/engineering-loop.json'), 'utf8'));
    assert.equal(config.pullRequest.baseBranch, 'release');
  } finally {
    cleanup(missing);
    cleanup(resolved);
  }
});

test('generates Flutter, Python, and Rust command templates', () => {
  const fixtures = [
    [{ 'pubspec.yaml': 'name: sample\n', 'pubspec.lock': 'packages:\n' }, 'flutter', /'flutter' 'pub' 'get' '--enforce-lockfile'/, /'flutter' 'analyze'/],
    [{ 'requirements.txt': 'pytest\n' }, 'python', /'python3' '-m' 'venv' '.omp\/runtime\/venv'/, /'.omp\/runtime\/venv\/bin\/python' '-m' 'pytest'/],
    [{ 'Cargo.toml': '[package]\nname = "sample"\nversion = "0.1.0"\n', 'Cargo.lock': '# lock\n' }, 'rust', /'cargo' 'fetch' '--locked'/, /'cargo' 'check'/],
  ];
  for (const [files, type, preparePattern, validatePattern] of fixtures) {
    const repo = createRepo(files);
    try {
      const result = bootstrap(repo, ['--type', type, '--no-baseline']);
      assert.equal(result.status, 0, `${type}: ${result.stderr}`);
      assert.match(readFileSync(join(repo, 'scripts/loop-prepare.sh'), 'utf8'), preparePattern);
      assert.match(readFileSync(join(repo, 'scripts/loop-validate.sh'), 'utf8'), validatePattern);
    } finally {
      cleanup(repo);
    }
  }
});

test('rejects ambiguous and unsupported auto-detection before writes', () => {
  const ambiguous = createRepo({ ...nodeFiles(), 'pyproject.toml': '[project]\nname="sample"\n' });
  const unsupported = createRepo({ 'README.txt': 'nothing\n' });
  try {
    const ambiguousResult = bootstrap(ambiguous, ['--no-baseline']);
    assert.equal(ambiguousResult.status, 1);
    assert.match(ambiguousResult.stderr, /Ambiguous project type/);
    assert.equal(existsSync(join(ambiguous, '.omp')), false);
    const unsupportedResult = bootstrap(unsupported, ['--no-baseline']);
    assert.equal(unsupportedResult.status, 1);
    assert.match(unsupportedResult.stderr, /Unable to detect project type/);
    assert.equal(existsSync(join(unsupported, '.omp')), false);
  } finally {
    cleanup(ambiguous);
    cleanup(unsupported);
  }
});

test('requires a clean Git worktree before writes', () => {
  const repo = createRepo(nodeFiles());
  try {
    writeFileSync(join(repo, 'local.txt'), 'dirty\n');
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /clean Git worktree/);
    assert.equal(existsSync(join(repo, '.omp')), false);
  } finally {
    cleanup(repo);
  }
});

test('treats committed identical generated files as an idempotent no-op', () => {
  const repo = createRepo(nodeFiles());
  try {
    assert.equal(bootstrap(repo, ['--no-baseline']).status, 0);
    commit(repo, 'bootstrap');
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 0, result.stderr);
    const output = json(result);
    assert.deepEqual(output.created, []);
    assert.deepEqual(output.replaced, []);
    assert.deepEqual(output.unchanged, [
      '.omp/engineering-loop.json',
      '.omp/AGENTS.md',
      'scripts/loop-prepare.sh',
      'scripts/loop-validate.sh',
    ]);
  } finally {
    cleanup(repo);
  }
});

test('detects conflicts before any generated file is written', () => {
  const repo = createRepo({ ...nodeFiles(), '.omp/engineering-loop.json': '{"unexpected":true}\n' });
  try {
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refusing to overwrite/);
    assert.equal(existsSync(join(repo, 'scripts/loop-prepare.sh')), false);
    assert.equal(existsSync(join(repo, '.gitignore')), false);
    assert.equal(readFileSync(join(repo, '.omp/engineering-loop.json'), 'utf8'), '{"unexpected":true}\n');
  } finally {
    cleanup(repo);
  }
});

test('force backs up conflicting generated files with unique names', () => {
  const repo = createRepo(nodeFiles());
  try {
    assert.equal(bootstrap(repo, ['--no-baseline']).status, 0);
    commit(repo, 'bootstrap');
    const config = join(repo, '.omp/engineering-loop.json');
    writeFileSync(config, '{"first":true}\n');
    commit(repo, 'first conflict');
    const first = bootstrap(repo, ['--force', '--no-baseline']);
    assert.equal(first.status, 0, first.stderr);
    const firstBackup = json(first).backups[0];
    assert.ok(firstBackup.includes('.backup.'));
    commit(repo, 'first forced replacement');
    writeFileSync(config, '{"second":true}\n');
    commit(repo, 'second conflict');
    const second = bootstrap(repo, ['--force', '--no-baseline']);
    assert.equal(second.status, 0, second.stderr);
    const secondBackup = json(second).backups[0];
    assert.notEqual(firstBackup, secondBackup);
    assert.equal(readFileSync(join(repo, firstBackup), 'utf8'), '{"first":true}\n');
    assert.equal(readFileSync(join(repo, secondBackup), 'utf8'), '{"second":true}\n');
  } finally {
    cleanup(repo);
  }
});

test('appends a standalone runtime ignore entry without overwriting .gitignore', () => {
  const repo = createRepo({ ...nodeFiles(), '.gitignore': 'node_modules/\n' });
  try {
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(repo, '.gitignore'), 'utf8'), 'node_modules/\n.omp/runtime/\n');
  } finally {
    cleanup(repo);
  }
});

test('dry-run reports its plan without writing files or running checks', () => {
  const repo = createRepo(nodeFiles());
  try {
    const result = bootstrap(repo, ['--dry-run']);
    assert.equal(result.status, 0, result.stderr);
    const output = json(result);
    assert.equal(output.dryRun, true);
    assert.equal(output.baseline, null);
    assert.deepEqual(output.created, [
      '.omp/engineering-loop.json',
      '.omp/AGENTS.md',
      'scripts/loop-prepare.sh',
      'scripts/loop-validate.sh',
    ]);
    assert.equal(existsSync(join(repo, '.omp')), false);
    assert.equal(existsSync(join(repo, '.gitignore')), false);
  } finally {
    cleanup(repo);
  }
});

test('baseline succeeds through fake project commands and records output', () => {
  const repo = createRepo(nodeFiles());
  const fakeBin = mkdtempSync(join(tmpdir(), 'loop-bootstrap-bin-'));
  try {
    const npm = join(fakeBin, 'npm');
    writeFileSync(npm, '#!/bin/sh\necho "fake npm $*"\nexit 0\n');
    chmodSync(npm, 0o755);
    const result = bootstrap(repo, [], { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` });
    assert.equal(result.status, 0, result.stderr);
    const output = json(result);
    assert.equal(output.baseline.passed, true);
    assert.match(output.baseline.prepare.stdout, /fake npm ci/);
    assert.match(output.baseline.validate.stdout, /VALIDATION_RESULT: PASS/);
  } finally {
    cleanup(repo);
    cleanup(fakeBin);
  }
});

test('baseline failure exits 2, preserves generated files, and reports failures', () => {
  const repo = createRepo(nodeFiles());
  const fakeBin = mkdtempSync(join(tmpdir(), 'loop-bootstrap-bin-'));
  try {
    const npm = join(fakeBin, 'npm');
    writeFileSync(npm, '#!/bin/sh\nif [ "$1" = "test" ]; then exit 7; fi\nexit 0\n');
    chmodSync(npm, 0o755);
    const result = bootstrap(repo, [], { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` });
    assert.equal(result.status, 2, result.stderr);
    const output = json(result);
    assert.equal(output.baseline.passed, false);
    assert.match(output.baseline.validate.stdout, /VALIDATION_RESULT: FAIL/);
    assert.match(output.baseline.validate.stdout, /FAILURES: npm-test/);
    assert.equal(existsSync(join(repo, '.omp/engineering-loop.json')), true);
    assert.equal(existsSync(join(repo, 'scripts/loop-validate.sh')), true);
  } finally {
    cleanup(repo);
    cleanup(fakeBin);
  }
});

test('Node generation rejects missing lockfiles and missing validation scripts', () => {
  const missingLock = createRepo({ 'package.json': '{"name":"fixture","scripts":{"test":"ok"}}\n' });
  const missingScript = createRepo({ 'package.json': '{"name":"fixture"}\n', 'package-lock.json': '{}\n' });
  try {
    const lockResult = bootstrap(missingLock, ['--no-baseline']);
    assert.equal(lockResult.status, 1);
    assert.match(lockResult.stderr, /lockfile/);
    const scriptResult = bootstrap(missingScript, ['--no-baseline']);
    assert.equal(scriptResult.status, 1);
    assert.match(scriptResult.stderr, /test or build script/);
  } finally {
    cleanup(missingLock);
    cleanup(missingScript);
  }
});


test('rejects an explicit type without its detected marker before writes', () => {
  const repo = createRepo(nodeFiles());
  try {
    const result = bootstrap(repo, ['--type', 'python', '--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /does not match detected markers/);
    assert.equal(existsSync(join(repo, '.omp')), false);
  } finally {
    cleanup(repo);
  }
});

test('requires a canonical Git toplevel repository path', () => {
  const repo = createRepo(nodeFiles());
  const nested = join(repo, 'nested');
  const alias = `${repo}-alias`;
  try {
    mkdirSync(nested);
    symlinkSync(repo, alias);
    const nestedResult = command(repo, process.execPath, [cli, '--repo', realpathSync(nested), '--no-baseline']);
    assert.equal(nestedResult.status, 1);
    assert.match(nestedResult.stderr, /Git worktree toplevel/);
    const aliasResult = command(repo, process.execPath, [cli, '--repo', alias, '--no-baseline']);
    assert.equal(aliasResult.status, 1);
    assert.match(aliasResult.stderr, /must be canonical/);
  } finally {
    cleanup(alias);
    cleanup(repo);
  }
});

test('rejects a symlinked generated target without following it', () => {
  const repo = createRepo(nodeFiles());
  const outside = mkdtempSync(join(tmpdir(), 'loop-bootstrap-outside-'));
  try {
    mkdirSync(join(repo, 'scripts'));
    symlinkSync(join(outside, 'prepare'), join(repo, 'scripts/loop-prepare.sh'));
    commit(repo, 'symlinked target');
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsafe generated destination/);
    assert.equal(existsSync(join(outside, 'prepare')), false);
    assert.equal(existsSync(join(repo, '.omp')), false);
  } finally {
    cleanup(repo);
    cleanup(outside);
  }
});

test('rejects a symlinked generated ancestor without following it', () => {
  const repo = createRepo(nodeFiles());
  const outside = mkdtempSync(join(tmpdir(), 'loop-bootstrap-outside-'));
  try {
    symlinkSync(outside, join(repo, 'scripts'));
    commit(repo, 'symlinked ancestor');
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsafe path component/);
    assert.equal(existsSync(join(outside, 'loop-prepare.sh')), false);
    assert.equal(existsSync(join(repo, '.omp')), false);
  } finally {
    cleanup(repo);
    cleanup(outside);
  }
});

test('Bun validation runs the package test script', () => {
  const repo = createRepo({
    'package.json': '{"name":"fixture","private":true,"scripts":{"test":"echo package-script"}}\n',
    'bun.lock': 'lockfile\n',
  });
  try {
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(repo, 'scripts/loop-validate.sh'), 'utf8'), /'bun' 'run' 'test'/);
  } finally {
    cleanup(repo);
  }
});

test('Python adapters use their declared environment runners', () => {
  const fixtures = [
    [{ 'pyproject.toml': '[project]\nname="sample"\n', 'uv.lock': 'lock\n' }, [/'env' 'UV_PROJECT_ENVIRONMENT=.omp\/runtime\/venv' 'uv' 'sync' '--frozen'/], /'env' 'UV_PROJECT_ENVIRONMENT=.omp\/runtime\/venv' 'uv' 'run' 'python' '-m' 'pytest'/],
    [{ 'pyproject.toml': '[tool.poetry]\nname="sample"\n', 'poetry.lock': 'lock\n' }, [/'env' 'POETRY_VIRTUALENVS_PATH=.omp\/runtime\/poetry-venvs' 'poetry' 'install' '--no-interaction'/], /'env' 'POETRY_VIRTUALENVS_PATH=.omp\/runtime\/poetry-venvs' 'poetry' 'run' 'python' '-m' 'pytest'/],
    [{ 'requirements.txt': 'pytest\n' }, [/'python3' '-m' 'venv' '.omp\/runtime\/venv'/, /'.omp\/runtime\/venv\/bin\/python' '-m' 'pip' 'install' '-r' 'requirements.txt'/], /'.omp\/runtime\/venv\/bin\/python' '-m' 'pytest'/],
    [{ 'pyproject.toml': '[project]\nname="sample"\n' }, [/'python3' '-m' 'venv' '.omp\/runtime\/venv'/, /'.omp\/runtime\/venv\/bin\/python' '-m' 'pip' 'install' '-e' '.'/], /'.omp\/runtime\/venv\/bin\/python' '-m' 'pytest'/],
  ];
  for (const [files, prepareChecks, validate] of fixtures) {
    const repo = createRepo(files);
    try {
      const result = bootstrap(repo, ['--no-baseline']);
      assert.equal(result.status, 0, result.stderr);
      const prepare = readFileSync(join(repo, 'scripts/loop-prepare.sh'), 'utf8');
      for (const expected of prepareChecks) assert.match(prepare, expected);
      assert.match(readFileSync(join(repo, 'scripts/loop-validate.sh'), 'utf8'), validate);
    } finally {
      cleanup(repo);
    }
  }
});

test('detects configured Ruff sections without mistaking a dependency for configuration', () => {
  const configured = createRepo({ 'pyproject.toml': '[project]\nname="sample"\n[tool.ruff.lint]\n' });
  const dependencyOnly = createRepo({ 'pyproject.toml': '[project]\nname="sample"\ndependencies=["ruff"]\n' });
  try {
    assert.equal(bootstrap(configured, ['--no-baseline']).status, 0);
    assert.match(readFileSync(join(configured, 'scripts/loop-validate.sh'), 'utf8'), /'ruff' 'check' '.'/);
    assert.equal(bootstrap(dependencyOnly, ['--no-baseline']).status, 0);
    assert.doesNotMatch(readFileSync(join(dependencyOnly, 'scripts/loop-validate.sh'), 'utf8'), /'ruff' 'check' '.'/);
  } finally {
    cleanup(configured);
    cleanup(dependencyOnly);
  }
});

test('preflights .gitignore before writing any generated file transactionally', () => {
  const repo = createRepo({ ...nodeFiles(), '.gitignore': '' });
  try {
    rmSync(join(repo, '.gitignore'));
    mkdirSync(join(repo, '.gitignore'));
    commit(repo, 'invalid gitignore destination');
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsafe generated destination/);
    assert.equal(existsSync(join(repo, '.omp')), false);
    assert.equal(existsSync(join(repo, 'scripts')), false);
  } finally {
    cleanup(repo);
  }
});

test('baseline runs only in a detached worktree and cannot mutate its source checkout', () => {
  const repo = createRepo(nodeFiles());
  const fakeBin = mkdtempSync(join(tmpdir(), 'loop-bootstrap-bin-'));
  try {
    const npm = join(fakeBin, 'npm');
    writeFileSync(npm, '#!/bin/sh\nmkdir -p .omp/runtime\ntouch .omp/runtime/baseline-command-ran\nexit 0\n');
    chmodSync(npm, 0o755);
    const result = bootstrap(repo, [], { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` });
    assert.equal(result.status, 0, result.stderr);
    const output = json(result);
    assert.equal(output.baseline.passed, true);
    assert.equal(existsSync(join(repo, '.omp/runtime/baseline-command-ran')), false);
    assert.doesNotMatch(git(repo, 'worktree', 'list', '--porcelain'), /engineering-loop-bootstrap-worktree-/);
  } finally {
    cleanup(repo);
    cleanup(fakeBin);
  }
});

test('rejects symlinked project metadata before reading it', () => {
  const repo = createRepo({ 'package-lock.json': '{"lockfileVersion":3}\n' });
  const outside = mkdtempSync(join(tmpdir(), 'loop-bootstrap-metadata-'));
  try {
    const packageFile = join(outside, 'package.json');
    writeFileSync(packageFile, '{"name":"outside","scripts":{"test":"echo outside"}}\n');
    symlinkSync(packageFile, join(repo, 'package.json'));
    commit(repo, 'symlinked metadata');
    const result = bootstrap(repo, ['--no-baseline']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsafe project metadata: package\.json/);
    assert.equal(existsSync(join(repo, '.omp')), false);
  } finally {
    cleanup(repo);
    cleanup(outside);
  }
});

test('force preserves conflicting binary files byte-for-byte in backups', () => {
  const original = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x0a]);
  const repo = createRepo({ ...nodeFiles(), '.omp/AGENTS.md': original });
  try {
    const result = bootstrap(repo, ['--force', '--no-baseline']);
    assert.equal(result.status, 0, result.stderr);
    const output = json(result);
    const backup = output.backups.find((file) => file.startsWith('.omp/AGENTS.md.backup.'));
    assert.ok(backup);
    assert.deepEqual(readFileSync(join(repo, backup)), original);
  } finally {
    cleanup(repo);
  }
});

test('baseline fails when project commands dirty the disposable worktree', () => {
  const repo = createRepo(nodeFiles());
  const fakeBin = mkdtempSync(join(tmpdir(), 'loop-bootstrap-bin-'));
  try {
    const npm = join(fakeBin, 'npm');
    writeFileSync(npm, '#!/bin/sh\ntouch unignored-baseline-artifact\nexit 0\n');
    chmodSync(npm, 0o755);
    const result = bootstrap(repo, [], { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` });
    assert.equal(result.status, 2, result.stderr);
    const output = json(result);
    assert.equal(output.baseline.passed, false);
    assert.equal(output.baseline.worktreeStatus.unchanged, false);
    assert.match(output.baseline.worktreeStatus.after.stdout, /unignored-baseline-artifact/);
    assert.equal(existsSync(join(repo, 'unignored-baseline-artifact')), false);
    assert.doesNotMatch(git(repo, 'worktree', 'list', '--porcelain'), /engineering-loop-bootstrap-worktree-/);
  } finally {
    cleanup(repo);
    cleanup(fakeBin);
  }
});
