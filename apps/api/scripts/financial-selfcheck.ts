import { spawn } from 'node:child_process';
import { join } from 'node:path';

// qa-01 gate self-test: run challenger-financial.spec.ts with a forced
// failure (FINANCIAL_SELF_CHECK=1) and assert the process exits non-zero.
// Guards the CI 'financial' gate (pnpm test:financial -> ts-node
// scripts/challenger-financial.spec.ts) against regressing to a summary
// that prints failures but exits 0. Exits 0 only when the child both
// reported a [FAIL] assertion and exited with code 1.

const spec = join(__dirname, 'challenger-financial.spec.ts');
const child = spawn(
  process.execPath,
  ['-r', 'ts-node/register', spec],
  {
    cwd: join(__dirname, '..'),
    env: { ...process.env, FINANCIAL_SELF_CHECK: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  }
);

let out = '';
child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));

child.on('error', (err) => {
  console.error('SELF-CHECK FAILED: could not spawn child:', err);
  process.exitCode = 1;
});

// 'close' fires after stdout/stderr streams have fully drained, so the
// captured output is complete when we assert on it.
child.on('close', (code) => {
  process.stdout.write(out);
  if (code !== 1) {
    console.error(`SELF-CHECK FAILED: expected exit code 1, got ${code}.`);
    process.exitCode = 1;
    return;
  }
  if (!out.includes('[FAIL]')) {
    console.error('SELF-CHECK FAILED: child exited 1 but reported no [FAIL] assertion.');
    process.exitCode = 1;
    return;
  }
  console.log('SELF-CHECK PASSED: forced failure exits non-zero; the financial gate fails the pipeline.');
});
