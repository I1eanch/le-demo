import { fileURLToPath } from 'node:url';

export default (pi) => ({
  name: 'loop_validate',
  label: 'Loop Validate',
  description: 'Runs the trusted validator for one engineering-loop run token.',
  parameters: pi.zod.object({ runToken: pi.zod.string().regex(/^[a-f0-9]{36}$/) }),
  async execute(_toolCallId, { runToken }, _onUpdate, _ctx, signal) {
    const cli = fileURLToPath(new URL('../skills/engineering-loop/bin/loopctl.mjs', import.meta.url));
    const result = await pi.exec('node', [cli, 'validate', '--repo', pi.cwd, '--token', runToken], { cwd: pi.cwd, signal });
    return {
      content: [{ type: 'text', text: result.stdout || result.stderr || 'Validator produced no output.' }],
      details: { exitCode: result.code, stdout: result.stdout, stderr: result.stderr, runToken },
      isError: result.code !== 0,
    };
  },
});
