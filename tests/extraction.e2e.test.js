import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { runExtraction } from '../server/extraction/extract.js';
import { renderOpportunitiesHtml, SELECT_SQL } from '../server/extraction/render.js';

const DATABASE_URL = process.env.DATABASE_URL;

function baseOutput(overrides = {}) {
  return {
    is_recruitment: true,
    notice_type: '招聘公告',
    company: { name: '示例单位', type: '国企', industry: '金融' },
    recruitment_start_date: null,
    deadline: { kind: 'fixed', date: '2027-01-31', time: null, start_date: null, start_time: null, ambiguous: false, text: '报名截止2027年1月31日' },
    locations: ['北京'],
    work_mode: null,
    positions: [{ title: '研究员', headcount: 2, headcount_text: '2人', education: '博士', majors: [], salary_text: null, locations: [], deadline: null, requirements: [], evidence: '招聘研究员2人' }],
    graduation_years: ['2027'],
    experience: '应届',
    application: { method: '网上报名', url: 'https://example.com/apply', email: null },
    requirements: [],
    multi_entity: false,
    evidence: ['示例证据'],
    confidence: 0.92,
    ...overrides,
  };
}

const PUBLISHED = '2026-12-20T02:00:00.000Z';
const FIXTURES = [
  {
    id: 'e2e-postdoc', title: '示例集团2027年博士后招收公告', body: '示例集团拟招收博士后，报名截止2027年1月31日。',
    reply: () => ({ content: JSON.stringify(baseOutput({ company: { name: '示例集团', type: '企业', industry: '金融' }, positions: [{ title: '博士后', headcount: null, headcount_text: null, education: '博士', majors: [], salary_text: null, locations: [], deadline: null, requirements: [], evidence: '拟招收博士后' }] })) }),
  },
  {
    id: 'e2e-multi', title: '示例学院2027年教师与辅导员招聘公告', body: '示例学院招聘专任教师4人、辅导员8人、高层次人才2人。',
    reply: () => ({ content: JSON.stringify(baseOutput({ notice_type: '校园招聘', company: { name: '示例学院', type: '高校', industry: '教育' }, locations: ['广州'], positions: [
      { title: '专任教师', headcount: 4, headcount_text: '4人', education: '硕士', majors: ['计算机'], salary_text: null, locations: ['广州'], deadline: null, requirements: ['博士优先'], evidence: '专任教师4人' },
      { title: '辅导员', headcount: 8, headcount_text: '8人', education: '硕士', majors: [], salary_text: null, locations: [], deadline: { kind: 'fixed', date: '2027-02-15', time: null, start_date: null, start_time: null, ambiguous: false, text: '辅导员截止2027年2月15日' }, requirements: [], evidence: '辅导员8人' },
      { title: null, headcount: 2, headcount_text: '2人', education: null, majors: [], salary_text: null, locations: [], deadline: null, requirements: [], evidence: '高层次人才2人' },
    ] })) }),
  },
  { id: 'e2e-notice', title: '示例公司2027年校园招聘宣讲会', body: '宣讲会安排：本周五下午三点。', reply: () => ({ content: JSON.stringify({ is_recruitment: false }) }) },
  {
    id: 'e2e-missing', title: '示例公司2027年校园招聘简章', body: '示例公司招聘专员，人数若干，截止时间另行通知。',
    reply: () => ({ content: JSON.stringify({ is_recruitment: true, company: { name: null, type: null, industry: null }, deadline: { kind: 'unknown' }, locations: [], positions: [{ title: '专员', headcount: null }], confidence: 0.8 }) }),
  },
  {
    id: 'e2e-retry', title: '示例公司2027届管理培训生招聘', body: '示例公司招聘管理培训生10人，报名截止2027年1月31日。',
    reply: (attempt) => attempt === 1 ? { status: 500 } : { content: JSON.stringify(baseOutput({ notice_type: '校园招聘', company: { name: '示例公司', type: '企业', industry: '制造业' }, positions: [{ title: '管理培训生', headcount: 10, headcount_text: '10人', education: '本科及以上', majors: [], salary_text: null, locations: [], deadline: null, requirements: [], evidence: '管理培训生10人' }] })) },
  },
  {
    id: 'e2e-early', title: '示例公司2027届秋季招聘', body: '示例公司秋季招聘，报名截止2026年12月1日。',
    reply: () => ({ content: JSON.stringify(baseOutput({ deadline: { kind: 'fixed', date: '2026-12-01', time: null, start_date: null, start_time: null, ambiguous: false, text: '报名截止2026年12月1日' } })) }),
  },
  { id: 'e2e-duplicate', title: '示例学院2027年教师与辅导员招聘公告（转载）', body: '重复转载', published: PUBLISHED, duplicate_of: 'e2e-multi', reply: () => { throw new Error('duplicate article must not be sent to the model'); } },
];

test('end-to-end workflow over real HTTP and PostgreSQL: multi-position rows, not_recruitment, failure and resume', { skip: !DATABASE_URL }, async () => {
  const parsed = new URL(DATABASE_URL);
  parsed.searchParams.delete('options');
  const admin = new pg.Client({ connectionString: parsed.toString() });
  await admin.connect();
  const schema = 'extract_e2e_' + process.pid + '_' + Date.now();
  await admin.query('CREATE SCHEMA ' + schema);
  const base = parsed.toString();
  const pool = new pg.Pool({ connectionString: base + (base.includes('?') ? '&' : '?') + 'options=' + encodeURIComponent('-c search_path=' + schema), max: 4 });
  const requests = [];
  const attempts = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push({ url: req.url, headers: req.headers, payload });
      const user = payload.messages?.[payload.messages.length - 1]?.content ?? '';
      const fixture = [...FIXTURES].sort((a, b) => b.title.length - a.title.length).find(item => user.includes(item.title));
      if (!fixture) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'unknown article' } })); return; }
      const attempt = (attempts.get(fixture.id) ?? 0) + 1;
      attempts.set(fixture.id, attempt);
      let reply;
      try { reply = fixture.reply(attempt); } catch (error) { res.writeHead(500); res.end(error.message); return; }
      if (reply.status) { res.writeHead(reply.status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'mock failure' } })); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'mock-model', choices: [{ message: { role: 'assistant', content: reply.content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const version = 'llm-e2e-test';
  try {
    await pool.query('CREATE TABLE collection_articles (id text PRIMARY KEY, url text NOT NULL, title text NOT NULL, body text, content_hash text NOT NULL, published_at timestamptz, duplicate_of text)');
    await pool.query('CREATE TABLE collection_evidence (article_id text NOT NULL, source text NOT NULL)');
    for (const fixture of FIXTURES) {
      await pool.query('INSERT INTO collection_articles (id,url,title,body,content_hash,published_at,duplicate_of) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
        fixture.id, 'https://example.com/' + fixture.id, fixture.title, fixture.body, 'hash-' + fixture.id, fixture.published ?? PUBLISHED, fixture.duplicate_of ?? null,
      ]);
    }
    await pool.query("INSERT INTO collection_evidence (article_id, source) SELECT id, 'e2e' FROM collection_articles WHERE duplicate_of IS NULL");
    await pool.query(await readFile(new URL('../server/extraction/schema.sql', import.meta.url), 'utf8'));
    await pool.query("INSERT INTO recruitment_opportunities (id, article_id, content_hash, extractor_version, opportunity_no, article_url, article_title) VALUES ('old-row','e2e-postdoc','hash-e2e-postdoc','old-rules',1,'https://example.com/e2e-postdoc','旧版本结果')");

    const config = { baseUrl: 'http://127.0.0.1:' + port + '/v1', apiKey: 'e2e-key', model: 'mock-model', timeoutMs: 5000, maxTokens: 2000, concurrency: 1, minConfidence: 0.6, maxBodyChars: 30000 };
    const first = await runExtraction(pool, { extractorVersion: version, config });
    assert.equal(first.scanned, 6);
    assert.equal(first.failed, 1);
    assert.equal(first.processed, 4);
    assert.equal(first.notRecruitment, 1);
    assert.equal(first.opportunities, 6);
    assert.equal(first.ready, 3);
    assert.equal(first.needsReview, 3);
    assert.equal(requests.length, 6, 'one model call per non-duplicate article');
    const request = requests[0];
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer e2e-key');
    assert.equal(request.payload.model, 'mock-model');
    assert.equal(request.payload.temperature, 0);
    assert.equal(request.payload.max_tokens, 2000);
    assert.deepEqual(request.payload.response_format, { type: 'json_object' });
    assert.equal(request.payload.messages[0].role, 'system');
    assert.match(request.payload.messages[0].content, /json/i);
    assert.match(request.payload.messages[1].content, /【文章标题】/);
    assert.ok(requests.every(item => !item.payload.messages[1].content.includes('（转载）')), 'duplicate article not sent');

    const jobs = Object.fromEntries((await pool.query('SELECT article_id, status, error FROM recruitment_extraction_jobs WHERE extractor_version=$1', [version])).rows.map(row => [row.article_id, row]));
    assert.equal(jobs['e2e-postdoc'].status, 'ready');
    assert.equal(jobs['e2e-multi'].status, 'ready');
    assert.equal(jobs['e2e-notice'].status, 'not_recruitment');
    assert.equal(jobs['e2e-missing'].status, 'needs_review');
    assert.equal(jobs['e2e-retry'].status, 'failed');
    assert.equal(jobs['e2e-retry'].error, 'LLM_HTTP_500');
    assert.equal(jobs['e2e-early'].status, 'needs_review');

    const rows = (await pool.query('SELECT article_id, opportunity_no, position_title, status, review_reasons, deadline_date::text AS deadline_date, locations FROM recruitment_opportunities WHERE extractor_version=$1 ORDER BY article_id, opportunity_no', [version])).rows;
    const byArticle = id => rows.filter(row => row.article_id === id);
    assert.equal(byArticle('e2e-postdoc').length, 1);
    assert.equal(byArticle('e2e-postdoc')[0].position_title, '博士后');
    assert.equal(byArticle('e2e-postdoc')[0].status, 'ready');
    assert.equal(byArticle('e2e-notice').length, 0);
    assert.equal(byArticle('e2e-retry').length, 0);
    const multi = byArticle('e2e-multi');
    assert.equal(multi.length, 3);
    assert.deepEqual(multi.map(row => row.opportunity_no), [1, 2, 3]);
    assert.deepEqual(multi.map(row => row.position_title), ['专任教师', '辅导员', null]);
    assert.equal(multi[0].status, 'ready');
    assert.equal(multi[1].status, 'ready');
    assert.equal(multi[1].deadline_date, '2027-02-15');
    assert.equal(multi[2].status, 'needs_review');
    assert.deepEqual(multi[2].review_reasons, ['position_title_missing']);
    const missing = byArticle('e2e-missing')[0];
    assert.equal(missing.status, 'needs_review');
    for (const reason of ['company_name_missing', 'company_type_missing', 'company_industry_missing', 'deadline_missing', 'location_missing']) assert.ok(missing.review_reasons.includes(reason), reason);
    const early = byArticle('e2e-early')[0];
    assert.equal(early.status, 'needs_review');
    assert.deepEqual(early.review_reasons, ['deadline_before_published']);
    const oldVersion = (await pool.query("SELECT count(*)::int AS n FROM recruitment_opportunities WHERE extractor_version='old-rules'")).rows[0].n;
    assert.equal(oldVersion, 0, 'replaced version rows are removed');

    const second = await runExtraction(pool, { extractorVersion: version, config });
    assert.equal(second.alreadyProcessed, 5);
    assert.equal(second.processed, 1);
    assert.equal(second.failed, 0);
    assert.equal(second.ready, 1);
    assert.equal(requests.length, 7, 'only the failed article is sent again');
    assert.equal(attempts.get('e2e-retry'), 2);
    const retryRow = (await pool.query("SELECT position_title, status FROM recruitment_opportunities WHERE extractor_version=$1 AND article_id='e2e-retry'", [version])).rows[0];
    assert.equal(retryRow.position_title, '管理培训生');
    assert.equal(retryRow.status, 'ready');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM recruitment_opportunities WHERE extractor_version=$1', [version])).rows[0].n, 7);
    assert.equal((await pool.query("SELECT status FROM recruitment_extraction_jobs WHERE extractor_version=$1 AND article_id='e2e-retry'", [version])).rows[0].status, 'ready');

    const displayRows = (await pool.query(SELECT_SQL)).rows;
    assert.equal(displayRows.length, 7);
    const displayHtml = renderOpportunitiesHtml(displayRows);
    assert.match(displayHtml, /<b>7<\/b><span>岗位行数/);
    assert.match(displayHtml, /<b>5<\/b><span>公告数/);
    assert.match(displayHtml, /管理培训生/);
    assert.match(displayHtml, /示例学院/);
    assert.ok(displayHtml.includes('申请方式'));
    const emptyHtml = renderOpportunitiesHtml([]);
    assert.match(emptyHtml, /暂无记录/);
    assert.match(emptyHtml, /<b>0<\/b><span>岗位行数/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await pool.end().catch(() => {});
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').catch(() => {});
    await admin.end().catch(() => {});
  }
});

test('renderer emits balanced markup for every application cell', () => {
  const base = { sources: ['campus:nju'], article_title: 'A', article_url: 'https://example.com', company_name: 'B', company_type: '企业', company_industry: '制造业', position_title: 'C', published: '2026-12-20', deadline_kind: 'long_term', locations: ['北京'], status: 'ready', review_reasons: [], opportunity_no: 1, extraction_source: 'model', extractor_version: 'llm-v7' };
  const rows = [
    { ...base, application_method: '邮箱报名' },
    { ...base, application_method: '邮箱报名', application_url: 'https://example.com/apply' },
    { ...base, application_method: '邮箱报名', application_url: 'https://example.com/apply', application_email: 'a@b.com' },
    { ...base, application_method: '现场报名', application_email: 'a@b.com' },
  ];
  const html = renderOpportunitiesHtml(rows);
  const cells = [...html.matchAll(/<td>((?:(?!<\/td>).)*?)<\/td><td class="details">/gs)].map(match => match[1]);
  assert.equal(cells.length, rows.length);
  for (const cell of cells) {
    const opens = (cell.match(/<div(?:\s|>)/g) || []).length;
    const closes = (cell.match(/<\/div>/g) || []).length;
    assert.equal(opens, closes, cell);
  }
  assert.ok(html.includes('<div>邮箱报名</div><div class="sub"><a href="https://example.com/apply"'));
});

test('renderer turns opportunity rows into the display table with positions and counts', () => {
  const rows = [
    { sources: ['campus:nju'], article_title: '示例学院2027年教师与辅导员招聘公告', article_url: 'https://example.com/multi', company_name: '示例学院', company_type: '高校', company_industry: '教育', position_title: '专任教师', published: '2026-12-20', start_date: null, deadline_date: '2027-01-31', deadline_time: '23:59:00', deadline_kind: 'fixed', locations: ['广州'], headcount_text: '4人', education: '硕士', majors: ['计算机'], graduation_years: ['2027'], status: 'ready', review_reasons: [], opportunity_no: 1, extractor_version: 'llm-v1', extraction_source: 'model' },
    { sources: ['campus:nju'], article_title: '示例学院2027年教师与辅导员招聘公告', article_url: 'https://example.com/multi', company_name: '示例学院', company_type: '高校', company_industry: '教育', position_title: null, published: '2026-12-20', start_date: null, deadline_date: null, deadline_time: null, deadline_kind: 'unknown', locations: ['广州'], headcount_text: '2人', education: null, majors: [], graduation_years: ['2027'], status: 'needs_review', review_reasons: ['deadline_missing', 'position_title_missing'], opportunity_no: 2, extractor_version: 'llm-v1', extraction_source: 'model' },
    { sources: ['campus:fudan'], article_title: '<script>alert(1)</script>公司招聘', article_url: 'https://example.com/x', company_name: 'A&B "公司"', company_type: '企业', company_industry: '制造业', position_title: '工程师', published: '2026-12-21', start_date: null, deadline_date: null, deadline_time: null, deadline_kind: 'long_term', locations: ['苏州'], headcount_text: null, education: '本科', majors: [], graduation_years: [], status: 'ready', review_reasons: [], opportunity_no: 1, extractor_version: 'llm-v1', extraction_source: 'model' },
  ];
  const html = renderOpportunitiesHtml(rows, { generatedAt: new Date('2026-12-30T14:28:00Z') });
  assert.match(html, /专任教师/);
  assert.match(html, /岗位 2/);
  assert.match(html, /<b>3<\/b><span>岗位行数/);
  assert.match(html, /<b>2<\/b><span>公告数/);
  assert.match(html, /<b>2<\/b><span>ready/);
  assert.match(html, /deadline_missing、position_title_missing/);
  assert.match(html, /长期/);
  assert.match(html, /LLM · llm-v1/);
  assert.ok(!html.includes('<script>alert(1)</script>'), 'article title is escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('A&amp;B &quot;公司&quot;'));
  assert.ok(SELECT_SQL.includes('position_title'));
  assert.ok(SELECT_SQL.includes('opportunity_no'));
});

test('cleanup on content hash change, duplicate marking and version switch', { skip: !DATABASE_URL }, async () => {
  const parsed = new URL(DATABASE_URL);
  parsed.searchParams.delete('options');
  const admin = new pg.Client({ connectionString: parsed.toString() });
  await admin.connect();
  const schema = 'extract_e2e_cleanup_' + process.pid + '_' + Date.now();
  await admin.query('CREATE SCHEMA ' + schema);
  const base = parsed.toString();
  const pool = new pg.Pool({ connectionString: base + (base.includes('?') ? '&' : '?') + 'options=' + encodeURIComponent('-c search_path=' + schema), max: 4 });
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const output = { is_recruitment: true, notice_type: '校园招聘', company: { name: '版本验证公司', type: '企业', industry: '制造业' }, deadline: { kind: 'fixed', date: '2027-03-01', time: null, ambiguous: false, text: '截止2027年3月1日' }, locations: ['苏州'], positions: [{ title: '工程师', headcount: 1 }], graduation_years: ['2027'], multi_entity: false, confidence: 0.9, evidence: ['版本验证'] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'cleanup-key', model: 'mock-model', timeoutMs: 5000, maxTokens: 1000, concurrency: 1, minConfidence: 0.6, maxBodyChars: 30000 };
  const v1 = 'llm-cleanup-v1';
  const v2 = 'llm-cleanup-v2';
  try {
    await pool.query('CREATE TABLE collection_articles (id text PRIMARY KEY, url text NOT NULL, title text NOT NULL, body text, content_hash text NOT NULL, published_at timestamptz, duplicate_of text)');
    await pool.query('CREATE TABLE collection_evidence (article_id text NOT NULL, source text NOT NULL)');
    await pool.query("INSERT INTO collection_articles (id,url,title,body,content_hash,published_at,duplicate_of) VALUES ('c1','https://example.com/c1','版本验证公司2027届校园招聘','原始正文','h1','2026-12-20T02:00:00Z',NULL),('c2','https://example.com/c2','版本验证公司2027届校园招聘（二）','原始正文二','h2','2026-12-20T02:00:00Z',NULL)");
    await pool.query("INSERT INTO collection_evidence (article_id, source) VALUES ('c1','e2e'),('c2','e2e')");
    const first = await runExtraction(pool, { extractorVersion: v1, config });
    assert.equal(first.processed, 2);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM recruitment_opportunities WHERE extractor_version=$1', [v1])).rows[0].n, 2);

    await pool.query("UPDATE collection_articles SET body='更新后的正文', content_hash='h1b' WHERE id='c1'");
    const second = await runExtraction(pool, { extractorVersion: v1, config });
    assert.equal(second.scanned, 2);
    assert.equal(second.alreadyProcessed, 1);
    assert.equal(second.processed, 1);
    const hashRows = (await pool.query('SELECT article_id, content_hash FROM recruitment_opportunities WHERE extractor_version=$1 ORDER BY article_id', [v1])).rows;
    assert.equal(hashRows.length, 2);
    assert.ok(hashRows.every(row => row.article_id !== 'c1' || row.content_hash === 'h1b'));
    assert.equal((await pool.query("SELECT status FROM recruitment_extraction_jobs WHERE extractor_version=$1 AND article_id='c1' AND content_hash='h1'", [v1])).rows[0].status, 'superseded');

    const third = await runExtraction(pool, { extractorVersion: v2, config });
    assert.equal(third.processed, 2);
    assert.ok((await pool.query('SELECT DISTINCT extractor_version FROM recruitment_opportunities')).rows.every(row => row.extractor_version === v2));
    assert.ok((await pool.query('SELECT status FROM recruitment_extraction_jobs WHERE extractor_version=$1', [v1])).rows.every(row => row.status === 'superseded'));

    const beforeSwitchBack = requests.length;
    const fourth = await runExtraction(pool, { extractorVersion: v1, config });
    assert.equal(fourth.processed, 2);
    assert.equal(fourth.alreadyProcessed, 0);
    assert.equal(requests.length, beforeSwitchBack + 2);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM recruitment_opportunities WHERE extractor_version=$1', [v1])).rows[0].n, 2);

    await pool.query("UPDATE collection_articles SET duplicate_of='c1' WHERE id='c2'");
    const fifth = await runExtraction(pool, { extractorVersion: v1, config });
    assert.equal(fifth.scanned, 1);
    const finalRows = (await pool.query('SELECT article_id FROM recruitment_opportunities ORDER BY article_id')).rows;
    assert.deepEqual(finalRows.map(row => row.article_id), ['c1']);
    assert.equal((await pool.query("SELECT status FROM recruitment_extraction_jobs WHERE extractor_version=$1 AND article_id='c2'", [v1])).rows[0].status, 'superseded');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await pool.end().catch(() => {});
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').catch(() => {});
    await admin.end().catch(() => {});
  }
});
