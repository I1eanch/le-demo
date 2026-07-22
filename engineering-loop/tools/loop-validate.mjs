import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';

export default (pi) => ({
  name: 'loop_validate',
  label: 'Loop Validate',
  description: 'Runs the trusted validator for one engineering-loop run token.',
  parameters: pi.zod.object({ runToken: pi.zod.string().regex(/^[a-f0-9]{36}$/) }),
  async execute(_toolCallId, { runToken }, _onUpdate, _ctx, signal) {
    const cli = fileURLToPath(new URL('../skills/engineering-loop/bin/loopctl.mjs', import.meta.url));
    const result = await pi.exec('node', [cli, 'validate', '--repo', pi.cwd, '--token', runToken], { cwd: pi.cwd, signal });
    const passed = result.code === 0 && /VALIDATION_RESULT: PASS/.test(result.stdout);
    let candidateCommit;
    if (passed) {
      const runDir = join(pi.cwd, '.omp', 'runtime', 'engineering-loop', runToken);
      const evidenceText = await readFile(join(runDir, 'evidence.json'), 'utf8');
      const evidence = JSON.parse(evidenceText);
      if (!evidence.passed || evidence.token !== runToken) throw new Error('Validation evidence does not match run token');
      candidateCommit = evidence.candidateCommit;
      const evidenceHash = createHash('sha256').update(evidenceText).digest('hex');
      await writeFile(join(runDir, 'attestation.json'), `${JSON.stringify({ verdict: 'PASS', candidateCommit, evidenceHash }, null, 2)}\n`);
    }
    return {
      content: [{ type: 'text', text: result.stdout || result.stderr || 'Validator produced no output.' }],
      details: { verdict: passed ? 'PASS' : 'FAIL', candidateCommit, exitCode: result.code, stdout: result.stdout, stderr: result.stderr, runToken },
      isError: !passed,
    };
  },
});
