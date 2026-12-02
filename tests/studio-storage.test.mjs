import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('Vercel requires durable Postgres instead of ephemeral SQLite', () => {
  const script = `
    const db = await import('./api/_lib/studio/db.js');
    const health = await db.studioHealth();
    process.stdout.write(JSON.stringify({
      driver: db.studioDriver(),
      label: db.storageLabel(),
      health
    }));
  `;
  const env = { ...process.env, VERCEL: '1' };
  delete env.DATABASE_URL;
  delete env.POSTGRES_URL;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const result = JSON.parse(run.stdout);
  assert.equal(result.driver, 'unavailable');
  assert.match(result.label, /DATABASE_URL required/);
  assert.equal(result.health.ok, false);
  assert.equal(result.health.driver, 'unavailable');
  assert.equal(result.health.ephemeral, false);
  assert.match(result.health.hint, /Neon Postgres/);
  assert.match(result.health.error, /DATABASE_URL or POSTGRES_URL/);
});
