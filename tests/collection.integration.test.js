import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { migrate, saveArticle, withRun, activeSources, promoteCandidate, rejectCandidate } from '../server/collection/store.js';
import { collect } from '../server/collection/collect.js';
import { loadConfig } from '../server/collection/cli.js';
import { normalizeTarget } from '../server/collection/target.js';

test('isolated PostgreSQL collection persistence and all connectors (synthetic provider responses)', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_test_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool); await migrate(pool);
    const db = await pool.connect();
    try {
      await saveArticle(db, { url: 'https://example.org/job', title: '校园招聘', text: 'first' }, 'test');
      await saveArticle(db, { url: 'https://example.org/job', title: '校园招聘', text: 'updated' }, 'test');
      assert.equal((await db.query('SELECT count(*) FROM collection_articles')).rows[0].count, '1');
      assert.equal((await db.query('SELECT body FROM collection_articles')).rows[0].body, 'updated');
    } finally { db.release(); }
    const config = await loadConfig(); config.limits.maxArticles = 30; config.search.queries = ['{cohort}届 校招']; config.search.count = 1;
    config.sources = [
      { type: 'wechat', name: '贵州人才博览会' },
      { type: 'wechat', name: '交大就业' },
      { type: 'wechat', name: '国资小新' },
    ];
    let searchCalls = 0; let refreshCalls = 0;
    const text = '2027届校园招聘岗位说明。'.repeat(20);
    const network = {
      checkPublic: async () => {},
      get: async url => {
        const u = new URL(url);
        let data;
        if (u.pathname === '/api/openapi.json') data = { paths: { '/api/test/mps': {get:{}}, '/api/test/mps/update/{mp_id}': {get:{}} } };
        else if (u.pathname === '/api/test/mps') data = {code:0,data:{list:[{id:'mp1',mp_name:u.searchParams.get('kw'),status:1}],total:1}};
        else if (u.pathname.includes('/update/')) { refreshCalls++; data = {code:0}; }
        else if (u.pathname.startsWith('/feed/')) return {status:200, body:`<rss><channel><item><title>校招</title><link>https://example.org/article</link><content:encoded><![CDATA[${text}]]></content:encoded></item></channel></rss>`};
        else { searchCalls++; data = {web:{results:[{url:'https://new-source.org/job'}]},query:{more_results_available:true}}; }
        return {status:200,body:JSON.stringify(data)};
      },
      page: async url => ({status:200,url,headers:{'content-type':'text/html'},body:`<title>校招</title><main>${text}</main>`}),
    };
    const env = { WERSS_BASE_URL:'http://localhost:8001',WERSS_ACCESS_KEY:'test',WERSS_SECRET_KEY:'test',BRAVE_SEARCH_API_KEY:'test' };
    let release; const gate = new Promise(r => { release = r; }); let entered; const started = new Promise(r => { entered = r; });
    const first = withRun(pool, async () => { entered(); await gate; return []; }); await started;
    assert.equal((await withRun(pool, async () => [])).status, 'skipped'); release(); await first;
    const result = await withRun(pool, db => collect(config,db,network,env));
    assert.equal(result.status,'ok'); assert.equal(refreshCalls,3); assert.equal(searchCalls,2);
    const discovery = (await pool.query("SELECT last_status,last_success_at FROM collection_sources WHERE id='search:discovery'")).rows[0];
    assert.equal(discovery.last_status, 'ok'); assert.ok(discovery.last_success_at);
    assert.equal((await pool.query('SELECT count(*) FROM collection_candidates')).rows[0].count,'1');
    const failed = await withRun(pool, db => collect(config,db,{...network, page:async()=>{throw new Error('HTTP_503');}},env));
    assert.equal(failed.status,'partial');
    assert.equal((await pool.query("SELECT body FROM collection_articles WHERE url='https://new-source.org/job'")).rows[0].body,text);
    assert.equal((await pool.query('SELECT count(*) FROM collection_evidence WHERE source LIKE $1',['wechat:%'])).rows[0].count,'3');
    const rejected = await withRun(pool, db => collect({...config,search:{...config.search,enabled:false},sources:[{type:'wechat',name:'交大就业',feedUrl:'http://evil.org/feed'}]},db,network,env));
    assert.equal(rejected.report[0].error,'CROSS_ORIGIN_SERVICE');
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('targeted search stores relevance, freshness and one unique article across duplicate URLs', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_target_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    const config = await loadConfig();
    config.sources = []; config.search.enabled = false; config.limits.maxArticles = 20;
    config.search.pages = 1; config.search.count = 10;
    config.targets = [normalizeTarget({ region: '贵州', industry: '大数据', freshnessDays: 30 })];
    const target = config.targets[0];
    const now = new Date('2026-11-22T00:00:00Z');
    const body = '贵州大数据校园招聘岗位说明。'.repeat(20);
    const queries = [];
    const network = {
      checkPublic: async () => {},
      get: async url => {
        const request = new URL(url);
        assert.equal(request.hostname, 'api.search.brave.com');
        queries.push(request.searchParams.get('q'));
        const results = [{ url: 'https://jobs.example.org/a' }, { url: 'https://university.edu.cn/b' },
          { url: 'https://old.example.org/c' }, { url: 'https://noise.example.org/d' }];
        return { status: 200, body: JSON.stringify({ web: { results }, query: { more_results_available: false } }) };
      },
      page: async url => {
        if (url.includes('noise')) return { status: 200, url, headers: { 'content-type': 'text/html' },
          body: `<title>美食节</title><main>${'校园美食活动'.repeat(20)}</main>` };
        if (url.includes('old')) return { status: 200, url, headers: { 'content-type': 'text/html' },
          body: `<meta property="article:published_time" content="2026-01-10T00:00:00Z"><title>贵州大数据校园招聘（往期）</title><main>${'贵州大数据往期校园招聘岗位说明。'.repeat(20)}</main>` };
        return { status: 200, url, headers: { 'content-type': 'text/html' },
          body: `<meta property="article:published_time" content="2026-11-20T00:00:00Z"><title>贵州大数据校园招聘</title><main>${body}</main>` };
      },
    };
    const result = await withRun(pool, db => collect(config, db, network, { BRAVE_SEARCH_API_KEY: 'test' }, now));
    assert.equal(queries.length, 3);
    const report = result.report.find(row => row.source === 'target:' + target.id);
    assert.equal(report.status, 'ok');
    assert.equal(report.discovered, 12); assert.equal(report.count, 9);
    assert.equal(report.filtered, 3); assert.equal(report.unique, 2); assert.equal(report.duplicate, 7);
    assert.equal(report.fresh, 1); assert.equal(report.stale, 1); assert.equal(report.unknown, 0);
    const storedTarget = (await pool.query('SELECT freshness_days,last_run_at FROM collection_targets WHERE id=$1', [target.id])).rows[0];
    assert.equal(storedTarget.freshness_days, 30); assert.ok(storedTarget.last_run_at);
    assert.equal((await pool.query('SELECT count(*) FROM collection_articles')).rows[0].count, '3');
    assert.equal((await pool.query('SELECT count(*) FROM collection_target_articles WHERE target_id=$1', [target.id])).rows[0].count, '3');
    const articles = (await pool.query('SELECT id,url,title,published_at,duplicate_of FROM collection_articles ORDER BY url')).rows;
    const duplicate = articles.find(row => row.url.includes('university.edu.cn'));
    assert.equal(duplicate.duplicate_of, articles.find(row => row.url.includes('jobs.example.org')).id);
    assert.equal(duplicate.published_at.toISOString(), '2026-11-20T00:00:00.000Z');
    assert.equal(articles.find(row => row.url.includes('old.example.org')).published_at.toISOString(), '2026-01-10T00:00:00.000Z');
    const second = await withRun(pool, db => collect(config, db, network, { BRAVE_SEARCH_API_KEY: 'test' }, now));
    const secondReport = second.report.find(row => row.source === 'target:' + target.id);
    assert.equal(secondReport.count, 9); assert.equal(secondReport.unique, 2);
    assert.equal((await pool.query('SELECT count(*) FROM collection_target_articles WHERE target_id=$1', [target.id])).rows[0].count, '3');
    const blockedConfig = { ...config, targets: [normalizeTarget({ region: '贵州' })] };
    const blocked = await withRun(pool, db => collect(blockedConfig, db, {}, {}, now));
    const blockedReport = blocked.report.find(row => row.source === 'target:贵州');
    assert.equal(blockedReport.status, 'blocked'); assert.equal(blockedReport.error, 'SEARCH_NOT_CONFIGURED');
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('source registry records health, backoff and disables removed config sources', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_sources_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    const config = await loadConfig();
    config.sources = [{ type: 'rss', url: 'https://example.org/feed.xml', intervalMinutes: 60 },
      { type: 'web', url: 'https://example.org/jobs', intervalMinutes: 1440 }];
    config.search = { ...config.search, enabled: false }; config.targets = [];
    const body = '校园招聘岗位说明'.repeat(20);
    const network = {
      page: async url => {
        if (url.includes('fail.example')) throw new Error('HTTP_503');
        return url.endsWith('feed.xml')
          ? { status: 200, url, headers: { 'content-type': 'application/xml', etag: 'v1' },
            body: `<rss><channel><item><title>校招</title><link>https://example.org/article</link><pubDate>Mon, 24 Nov 2026 00:00:00 GMT</pubDate><content:encoded><![CDATA[${body}]]></content:encoded></item></channel></rss>` }
          : { status: 200, url, headers: { 'content-type': 'text/html' }, body: `<title>校招</title><main>${body}</main>` };
      },
      get: async () => { throw new Error('HTTP_503'); },
    };
    const ok = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z'), { onlyTypes: ['rss'] }));
    assert.equal(ok.status, 'ok');
    assert.equal((await pool.query("SELECT enabled FROM collection_sources WHERE id='web:https://example.org/jobs'")).rows[0].enabled, true);
    const source = (await pool.query('SELECT * FROM collection_sources WHERE id=$1', ['rss:https://example.org/feed.xml'])).rows[0];
    assert.equal(source.kind, 'rss'); assert.equal(source.enabled, true); assert.equal(source.interval_minutes, 60);
    assert.equal(source.last_status, 'ok'); assert.equal(source.fail_count, 0); assert.ok(source.last_success_at);
    assert.ok(source.next_run_at > new Date('2026-11-24T00:00:00Z'));
    assert.equal((await pool.query('SELECT status,count FROM collection_source_runs')).rows[0].status, 'ok');

    const conditional = { ...network, page: async (url, _redirects, etag) => etag === 'v1'
      ? { status: 304, url, headers: {} }
      : network.page(url) };
    const unchanged = await withRun(pool, db => collect(config, db, conditional, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(unchanged.report[0].notModified, true); assert.equal(unchanged.report[0].count, 0);

    const notDue = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z'), { onlyDue: true, onlyTypes: ['rss'] }));
    assert.equal(notDue.report.length, 0);
    await pool.query("UPDATE collection_sources SET next_run_at=now() - interval '1 minute'");
    const due = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z'), { onlyDue: true, onlyTypes: ['rss'] }));
    assert.equal(due.report.length, 1);

    config.sources = [];
    await withRun(pool, db => collect(config, db, {}, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal((await pool.query('SELECT enabled FROM collection_sources')).rows[0].enabled, false);

    config.sources = [{ type: 'rss', url: 'https://fail.example/feed.xml', intervalMinutes: 60 }];
    await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    const failed = (await pool.query('SELECT * FROM collection_sources WHERE id=$1', ['rss:https://fail.example/feed.xml'])).rows[0];
    assert.equal(failed.last_status, 'failed'); assert.equal(failed.fail_count, 1); assert.ok(failed.next_run_at);
    const firstNext = +failed.next_run_at;
    await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    const failedAgain = (await pool.query('SELECT * FROM collection_sources WHERE id=$1', ['rss:https://fail.example/feed.xml'])).rows[0];
    assert.equal(failedAgain.fail_count, 2); assert.ok(+failedAgain.next_run_at >= firstNext);
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('discovery candidates can be promoted to a manual source and run', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_candidates_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    await pool.query(`INSERT INTO collection_candidates(domain,url,query,source_id)
      VALUES('newsite.example','https://newsite.example/job/1','校园招聘','search:discovery')`);
    const promoted = await promoteCandidate(pool, 'https://newsite.example/job/1');
    assert.equal(promoted.source, 'web:https://newsite.example/');
    const manual = (await pool.query("SELECT managed_by,enabled FROM collection_sources WHERE id='web:https://newsite.example/'")).rows[0];
    assert.equal(manual.managed_by, 'manual'); assert.equal(manual.enabled, true);
    assert.equal((await pool.query("SELECT status FROM collection_candidates WHERE url='https://newsite.example/job/1'")).rows[0].status, 'active');

    await pool.query(`INSERT INTO collection_candidates(domain,url,query) VALUES('reject.example','https://reject.example/x','q')`);
    await rejectCandidate(pool, 'https://reject.example/x');
    assert.equal((await pool.query("SELECT status FROM collection_candidates WHERE url='https://reject.example/x'")).rows[0].status, 'rejected');

    const config = await loadConfig();
    config.sources = []; config.search = { ...config.search, enabled: false }; config.targets = [];
    const body = '校园招聘岗位说明'.repeat(20);
    const network = { page: async url => ({ status: 200, url, headers: { 'content-type': 'text/html' },
      body: `<title>校招</title><main>${body}</main>` }) };
    const result = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    const row = result.report.find(item => item.source === 'web:https://newsite.example/');
    assert.ok(row); assert.equal(row.status, 'ok'); assert.equal(row.count, 1);
    assert.ok((await activeSources(pool)).some(source => source.url === 'https://newsite.example/'));
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('sitemap and JSON API sources normalize and persist articles', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_connectors_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    const config = await loadConfig();
    config.sources = [
      { type: 'sitemap', url: 'https://example.org/sitemap.xml', maxSitemaps: 2 },
      { type: 'api', url: 'https://example.org/api/jobs', itemsPath: 'data.items', urlField: 'link',
        titleField: 'name', bodyField: 'content', publishedField: 'publishedAt' },
    ];
    config.search = { ...config.search, enabled: false }; config.targets = [];
    const html = `<title>校招</title><main>${'校园招聘岗位说明'.repeat(20)}</main>`;
    const network = {
      page: async url => {
        if (url.endsWith('/sitemap.xml')) return { status: 200, url, headers: { 'content-type': 'application/xml' },
          body: '<urlset><url><loc>https://example.org/jobs/1</loc></url><url><loc>https://example.org/jobs/2</loc></url><url><loc>https://example.org/news/1</loc></url></urlset>' };
        if (url.endsWith('/api/jobs')) return { status: 200, url, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data: { items: [{ link: '/api-job', name: '接口校招', content: '<p>' + '接口岗位说明'.repeat(20) + '</p>', publishedAt: '2026-11-20' }] } }) };
        return { status: 200, url, headers: { 'content-type': 'text/html' }, body: html };
      },
    };
    const result = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    const sitemap = result.report.find(row => row.source === 'sitemap:https://example.org/sitemap.xml');
    const api = result.report.find(row => row.source === 'api:https://example.org/api/jobs');
    assert.equal(sitemap.status, 'ok'); assert.equal(sitemap.count, 2);
    assert.equal(api.status, 'ok'); assert.equal(api.count, 1);
    assert.equal(sitemap.unknown, 2); assert.equal(api.fresh, 1);
    assert.equal((await pool.query('SELECT count(*) FROM collection_articles')).rows[0].count, '3');
    assert.equal((await pool.query("SELECT freshness FROM collection_articles WHERE url='https://example.org/api-job'")).rows[0].freshness, 'fresh');
    assert.equal((await pool.query("SELECT freshness FROM collection_articles WHERE url='https://example.org/jobs/1'")).rows[0].freshness, 'unknown');
    assert.equal((await pool.query("SELECT url FROM collection_articles WHERE url='https://example.org/api-job'")).rowCount, 1);
    assert.equal((await pool.query("SELECT kind,last_status FROM collection_sources WHERE id='api:https://example.org/api/jobs'")).rows[0].last_status, 'ok');
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('JSON API pagination advances and resets its cursor', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_api_page_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    const config = await loadConfig();
    config.sources = [{ type: 'api', url: 'https://example.org/api/jobs', itemsPath: 'data.items',
      urlField: 'link', titleField: 'name', bodyField: 'content',
      pagination: { mode: 'page', pageParam: 'page', maxPages: 1 } }];
    config.search = { ...config.search, enabled: false }; config.targets = [];
    const body = '接口岗位说明'.repeat(20);
    const network = { page: async url => {
      const request = new URL(url);
      const cursor = request.searchParams.get('cursor');
      const page = Number(request.searchParams.get('page') ?? '1');
      const items = request.searchParams.has('page')
        ? (page === 1 ? [{ link: '/a', name: '第一页', content: body }]
          : page === 2 ? [{ link: '/b', name: '第二页', content: body }] : [])
        : cursor === null ? [{ link: '/a', name: '第一页', content: body }]
          : cursor === 'c2' ? [{ link: '/b', name: '第二页', content: body }] : [];
      return { status: 200, url, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: { items, next: cursor === null ? 'c2' : null } }) };
    } };
    const first = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(first.report.find(row => row.source.startsWith('api:')).count, 1);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='api:https://example.org/api/jobs'")).rows[0].cursor, { page: 2 });
    const second = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(second.report.find(row => row.source.startsWith('api:')).count, 1);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='api:https://example.org/api/jobs'")).rows[0].cursor, { page: 3 });
    const third = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(third.report.find(row => row.source.startsWith('api:')).count, 0);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='api:https://example.org/api/jobs'")).rows[0].cursor, {});

    config.sources[0].pagination = { mode: 'cursor', cursorParam: 'cursor', nextPath: 'data.next', maxPages: 1 };
    await pool.query("UPDATE collection_sources SET cursor='{}' WHERE id='api:https://example.org/api/jobs'");
    const cursorFirst = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(cursorFirst.report.find(row => row.source.startsWith('api:')).count, 1);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='api:https://example.org/api/jobs'")).rows[0].cursor, { cursor: 'c2' });
    const cursorSecond = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(cursorSecond.report.find(row => row.source.startsWith('api:')).count, 1);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='api:https://example.org/api/jobs'")).rows[0].cursor, {});
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('inbox source ingests forwarded email/IM JSONL and advances its cursor', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_inbox_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  const directory = await mkdtemp(join(tmpdir(), 'collection-inbox-'));
  try {
    await migrate(pool);
    await writeFile(join(directory, 'messages.jsonl'), [
      JSON.stringify({ url: 'https://inbox.example/a', title: 'IM 校招', text: '群消息校招岗位说明'.repeat(20), publishedAt: '2026-11-20' }),
      JSON.stringify({ url: 'https://inbox.example/b', title: '邮件校招' }),
    ].join('\n') + '\n');
    const config = await loadConfig();
    config.sources = [{ type: 'inbox', name: 'forwarder', dir: directory, intervalMinutes: 5 }];
    config.search = { ...config.search, enabled: false }; config.targets = [];
    const html = `<title>邮件校招</title><main>${'邮件校招岗位说明'.repeat(20)}</main>`;
    const network = { page: async url => ({ status: 200, url, headers: { 'content-type': 'text/html' }, body: html }) };
    const first = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(first.report[0].count, 2);
    assert.equal((await pool.query('SELECT count(*) FROM collection_articles')).rows[0].count, '2');
    const source = (await pool.query("SELECT kind,cursor FROM collection_sources WHERE id='inbox:forwarder'")).rows[0];
    assert.equal(source.kind, 'inbox'); assert.deepEqual(source.cursor, { lines: { 'messages.jsonl': 2 } });
    const second = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(second.report[0].count, 0);
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); await rm(directory, { recursive: true, force: true }); }
});
test('POST JSON API sends body pagination and uses URL/title templates', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_api_post_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    const config = await loadConfig();
    config.sources = [{ type: 'api', url: 'https://gp-api.example/list', method: 'POST',
      body: { is_graduates: true, page_size: 2 }, itemsPath: 'data.list',
      urlTemplate: 'https://jobs.example/{job_id}', titleTemplate: '{job_name} - {company_name}',
      bodyField: 'contents', pagination: { mode: 'page', bodyPageField: 'page', maxPages: 1 } }];
    config.search = { ...config.search, enabled: false }; config.targets = [];
    let seenBody = null;
    const network = { get: async (_url, options) => {
      seenBody = options.body;
      return { status: 200, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: { list: [
          { job_id: '1', job_name: '岗位一', company_name: '公司甲', contents: '岗位说明'.repeat(30) },
          { job_id: '2', job_name: '岗位二', company_name: '公司乙', contents: '岗位说明'.repeat(30) },
        ] } }) };
    } };
    const result = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(seenBody.page, 1); assert.equal(seenBody.is_graduates, true);
    assert.equal(result.report[0].count, 2); assert.equal(result.report[0].cursor.page, 2);
    const rows = (await pool.query('SELECT url,title FROM collection_articles ORDER BY url')).rows;
    assert.equal(rows[0].url, 'https://jobs.example/1');
    assert.equal(rows[0].title, '岗位一 - 公司甲');
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
test('sitemap cursor advances across runs', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must reference an independent test DB');
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await admin.connect();
  const schema = 'collection_sitemap_cursor_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const connection = new URL(process.env.TEST_DATABASE_URL); connection.searchParams.set('options', '-c search_path=' + schema);
  const pool = new pg.Pool({ connectionString: connection.href });
  try {
    await migrate(pool);
    const config = await loadConfig();
    config.sources = [{ type: 'sitemap', url: 'https://example.org/sitemap.xml', urlPattern: '/job/' }];
    config.search = { ...config.search, enabled: false }; config.targets = []; config.limits.maxLinks = 1;
    const html = `<title>校招</title><main>${'校园招聘岗位说明'.repeat(20)}</main>`;
    const network = { page: async url => url.endsWith('/sitemap.xml')
      ? { status: 200, url, headers: { 'content-type': 'application/xml' },
        body: '<urlset><url><loc>https://example.org/job/1</loc></url><url><loc>https://example.org/job/2</loc></url></urlset>' }
      : { status: 200, url, headers: { 'content-type': 'text/html' }, body: html } };
    const first = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(first.report[0].count, 1);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='sitemap:https://example.org/sitemap.xml'")).rows[0].cursor,
      { sitemapAfter: 'https://example.org/job/1' });
    const second = await withRun(pool, db => collect(config, db, network, {}, new Date('2026-11-24T00:00:00Z')));
    assert.equal(second.report[0].count, 1);
    assert.deepEqual((await pool.query("SELECT cursor FROM collection_sources WHERE id='sitemap:https://example.org/sitemap.xml'")).rows[0].cursor, {});
    assert.equal((await pool.query('SELECT count(*) FROM collection_articles')).rows[0].count, '2');
  } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
