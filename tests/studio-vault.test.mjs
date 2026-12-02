import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('production secret vault refuses the predictable local fallback', () => {
  const script = `
    process.env.VERCEL = '1';
    delete process.env.STUDIO_SECRET;
    delete process.env.JWT_SECRET;
    delete process.env.NEXORA_SECRET;
    const ai = await import('./api/_lib/studio/ai.js');
    let rejected = false;
    try { ai.encryptSecret('example-token-value'); }
    catch (error) { rejected = error?.code === 'secret_vault_unconfigured'; }
    process.env.STUDIO_SECRET = 'test-only-stable-secret-with-enough-entropy';
    const encrypted = ai.encryptSecret('example-token-value');
    const decrypted = ai.decryptSecret(encrypted);
    process.stdout.write(JSON.stringify({ rejected, encrypted, decrypted }));
  `;
  const env = { ...process.env };
  delete env.STUDIO_SECRET;
  delete env.JWT_SECRET;
  delete env.NEXORA_SECRET;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const result = JSON.parse(run.stdout);
  assert.equal(result.rejected, true);
  assert.notEqual(result.encrypted, 'example-token-value');
  assert.equal(result.decrypted, 'example-token-value');
});
