import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Review mode uses the runtime capability contract and requests real server checks', async () => {
  const source = await readFile(new URL('../src/studio/state.jsx', import.meta.url), 'utf8');
  assert.match(source, /session\?\.runtime\?\.canRun/);
  assert.doesNotMatch(source, /session\?\.runtime\?\.ready/);
  assert.match(source, /runChecks\(\{ includeServer: true, quiet: true \}\)/);
  assert.match(source, /Configure an isolated execution engine to run server commands/);
  assert.match(source, /npm install --no-audit --no-fund && npm test && npm run build/);
  assert.match(source, /timeoutMs: 180_000/);
});
