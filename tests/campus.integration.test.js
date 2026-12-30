import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from '../server/collection/cli.js';
import { collect } from '../server/collection/collect.js';
import { withRun } from '../server/collection/store.js';

test('a repeated campus run skips DB-known URLs and does not re-fetch article detail', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  const schema = 'campus_incremental_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL);
  connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    const config = await loadConfig();
    config.sources = [{
      type: 'campus', site: 'fudan', name: 'Fudan incremental test',
      url: 'https://career.fudan.edu.cn/', feeds: ['news'], intervalMinutes: 1440,
    }];
    config.search = { ...config.search, enabled: false };
    config.targets = [];
    config.limits = { ...config.limits, maxArticles: 10 };
    const now = new Date('2026-12-14T12:00:00Z');
    const recent = Math.floor(Date.parse('2026-12-10T02:00:00Z') / 1000);
    const content = '<p>' + '校园招聘岗位说明与报名方式。'.repeat(20) + '</p>';
    const calls = [];
    const network = {
      async get(url, options = {}) {
        calls.push(String(url));
        const path = new URL(url).pathname;
        if (path === '/mobile.php/wx/getselock') {
          return { status: 200, body: JSON.stringify({ code: 0, data: { lock: 'lock-1', expTime: Math.floor(Date.now() / 1000) + 3600 } }) };
        }
        if (path === '/mobile.php/Article/getlist') {
          return { status: 200, body: JSON.stringify({ code: 0, data: { list: [
            { id: 'incremental-a', title: '增量文章 A', addtime: recent },
            { id: 'incremental-b', title: '增量文章 B', addtime: recent },
          ] } }) };
        }
        if (path === '/mobile.php/Article/detail') {
          const form = new URLSearchParams(options.body);
          return { status: 200, body: JSON.stringify({ code: 0, data: { title: '增量文章 ' + form.get('id'), content } }) };
        }
        throw new Error('UNEXPECTED_REQUEST:' + path);
      },
      async checkPublic() {},
    };
    const run = () => withRun(pool, db => collect(config, db, network, {}, now, {
      discovery: false, targets: false, onlyTypes: ['campus'],
    }));
    const first = await run();
    const firstDetails = calls.filter(url => url.includes('/Article/detail')).length;
    const firstRow = first.report.find(row => row.source === 'campus:fudan');
    assert.equal(firstRow.count, 2);
    assert.equal(firstRow.skippedExisting, 0);
    const second = await run();
    const secondDetails = calls.filter(url => url.includes('/Article/detail')).length;
    const secondRow = second.report.find(row => row.source === 'campus:fudan');
    assert.equal(secondRow.count, 0);
    assert.equal(secondRow.skippedExisting, 2);
    assert.equal(secondDetails, firstDetails);
    const articles = await pool.query('SELECT url,body FROM collection_articles ORDER BY url');
    assert.equal(articles.rowCount, 2);
    assert.ok(articles.rows.every(row => row.body.length >= 80));
    const evidence = await pool.query("SELECT count(*)::int AS count FROM collection_evidence WHERE source='campus:fudan'");
    assert.equal(evidence.rows[0].count, 2);
    const index = await pool.query("SELECT 1 FROM pg_indexes WHERE schemaname=$1 AND indexname='collection_evidence_source'", [schema]);
    assert.equal(index.rowCount, 1);
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  }
});
