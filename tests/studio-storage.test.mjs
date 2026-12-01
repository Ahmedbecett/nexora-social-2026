import test from 'node:test';
import assert from 'node:assert/strict';

const previous = {
  vercel: process.env.VERCEL,
  databaseUrl: process.env.DATABASE_URL,
  postgresUrl: process.env.POSTGRES_URL,
};

process.env.VERCEL = '1';
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;

const db = await import('../api/_lib/studio/db.js');

test('Vercel requires durable Postgres instead of ephemeral SQLite', async () => {
  assert.equal(db.studioDriver(), 'unavailable');
  assert.match(db.storageLabel(), /DATABASE_URL required/);

  const health = await db.studioHealth();
  assert.equal(health.ok, false);
  assert.equal(health.driver, 'unavailable');
  assert.equal(health.ephemeral, false);
  assert.match(health.hint, /Neon Postgres/);
  assert.match(health.error, /DATABASE_URL or POSTGRES_URL/);
});

test.after(() => {
  if (previous.vercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = previous.vercel;
  if (previous.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previous.databaseUrl;
  if (previous.postgresUrl === undefined) delete process.env.POSTGRES_URL;
  else process.env.POSTGRES_URL = previous.postgresUrl;
});
