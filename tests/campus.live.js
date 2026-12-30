// Live campus collector smoke run: external requests, isolated schema, no personal records.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import { loadConfig } from '../server/collection/cli.js';
import { collect } from '../server/collection/collect.js';
import { createNetwork } from '../server/collection/network.js';
import { withRun } from '../server/collection/store.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to an independent test database');
const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
await admin.connect();
const schema = 'campus_live_' + randomUUID().replaceAll('-', '');
await admin.query('CREATE SCHEMA ' + schema);
const connection = new URL(process.env.TEST_DATABASE_URL);
connection.searchParams.set('options', '-c search_path=' + schema);
const pool = new pg.Pool({ connectionString: connection.href });

try {
  const config = await loadConfig();
  config.sources = config.sources.filter(source => source.type === 'campus' && source.enabled !== false);
  config.search = { ...config.search, enabled: false };
  config.targets = [];
  const now = new Date();
  const result = await withRun(pool, db => collect(config, db, createNetwork(config.limits), process.env, now, {
    discovery: false,
    targets: false,
    onlyTypes: ['campus'],
  }));
  const articles = (await pool.query(`SELECT a.url, a.title, a.body AS content, a.published_at, a.freshness,
      a.classification, length(a.body) AS characters, a.duplicate_of,
      (SELECT string_agg(e.source, ', ' ORDER BY e.source) FROM collection_evidence e WHERE e.article_id = a.id) AS sources
    FROM collection_articles a
    WHERE EXISTS (SELECT 1 FROM collection_evidence e WHERE e.article_id = a.id AND e.source LIKE 'campus:%')
    ORDER BY a.published_at DESC NULLS LAST, a.title`)).rows;
  assert.ok(articles.length > 0, 'CAMPUS_LIVE_EMPTY');
  assert.ok(articles.every(article => typeof article.content === 'string' && article.content.length >= 80),
    'CAMPUS_LIVE_CONTENT_MISSING');
  const unique = articles.filter(article => !article.duplicate_of).length;
  const sourceLabels = [...new Set(articles.flatMap(article => String(article.sources ?? '').split(', ').filter(Boolean)))].sort();
  console.log(`status=${result.status}`);
  console.log(`articles=${articles.length} unique=${unique} sources=${sourceLabels.join(', ')}`);
  console.log(`content_chars=${articles.reduce((sum, article) => sum + Number(article.characters), 0)}`);
  for (const row of result.report) {
    console.log(`${row.source} status=${row.status} count=${row.count} errors=${row.errors.join(', ') || '-'}`);
    for (const feed of row.feeds ?? []) {
      console.log(`  ${feed.key} count=${feed.count} skippedExisting=${feed.skippedExisting} skippedFiltered=${feed.skippedFiltered} pages=${feed.pages} incrementalStopped=${feed.incrementalStopped} errors=${feed.errors.join(', ') || '-'}`);
    }
  }
  process.exitCode = result.status === 'ok' ? 0 : 2;
} finally {
  await pool.end();
  await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
  await admin.end();
}
