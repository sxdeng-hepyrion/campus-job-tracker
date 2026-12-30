// Live smoke test: external requests, isolated schema, no personal records.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from '../server/collection/cli.js';
import { collect } from '../server/collection/collect.js';
import { createNetwork } from '../server/collection/network.js';
import { withRun } from '../server/collection/store.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to an independent test database');
const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
await admin.connect();
const schema = 'collection_live_' + randomUUID().replaceAll('-', '');
await admin.query('CREATE SCHEMA ' + schema);
const url = new URL(process.env.TEST_DATABASE_URL); url.searchParams.set('options', '-c search_path=' + schema);
const pool = new pg.Pool({ connectionString: url.href });
try {
  const config = await loadConfig();
  config.sources.push({ type: 'web', url: 'https://tw.seiee.sjtu.edu.cn/seiee_mobile/info/6355.htm' });
  const result = await withRun(pool, db => collect(config, db, createNetwork(config.limits)));
  const articles = (await pool.query('SELECT url,title,classification,length(body) AS characters FROM collection_articles')).rows;
  console.log(`status=${result.status} articles=${articles.length}`);
  for (const row of result.report) {
    console.log(`${row.source} status=${row.status} count=${row.count} errors=${row.errors.join(', ') || '-'}`);
  }
  process.exitCode = result.status === 'ok' ? 0 : 2;
} finally {
  await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end();
}
