import test from 'node:test';
import assert from 'node:assert/strict';

const names = ['VERCEL', 'STUDIO_SECRET', 'JWT_SECRET', 'NEXORA_SECRET'];
const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
process.env.VERCEL = '1';
for (const name of names.slice(1)) delete process.env[name];

const ai = await import('../api/_lib/studio/ai.js');

test('production secret vault refuses the predictable local fallback', () => {
  assert.throws(
    () => ai.encryptSecret('example-token-value'),
    (error) => error?.code === 'secret_vault_unconfigured',
  );
});

test('a configured stable production secret can encrypt and decrypt', () => {
  process.env.STUDIO_SECRET = 'test-only-stable-secret-with-enough-entropy';
  const encrypted = ai.encryptSecret('example-token-value');
  assert.notEqual(encrypted, 'example-token-value');
  assert.equal(ai.decryptSecret(encrypted), 'example-token-value');
});

test.after(() => {
  for (const name of names) {
    if (previous[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
});
