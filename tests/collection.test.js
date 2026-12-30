import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonical, contentFingerprint, headSimilarity, parseApi, parseDate, parseFeed, parsePage, parseSitemap, matchWechat, due, classify, sameTitle } from '../server/collection/parse.js';
import { normalizeTarget, targetQueries, relevance, freshnessOf } from '../server/collection/target.js';
import { createNetwork, publicAddress } from '../server/collection/network.js';
import { collect } from '../server/collection/collect.js';
import { loadConfig } from '../server/collection/cli.js';
import { readInbox } from '../server/collection/inbox.js';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('URL identity preserves business and WeChat identity parameters', () => {
  assert.equal(canonical('https://a.org/job?from=campus&utm_source=x&id=1#top'), 'https://a.org/job?from=campus&id=1');
  assert.equal(canonical('https://mp.weixin.qq.com/s?mid=1&__biz=x&idx=2&from=share'), 'https://mp.weixin.qq.com/s?__biz=x&idx=2&mid=1');
  assert.equal(canonical('https://mp.weixin.qq.com/s?__biz=x&mid=1&idx=2&sn=abc&scene=21&srcid=xyz&from=singlemessage#rd'),
    'https://mp.weixin.qq.com/s?__biz=x&idx=2&mid=1&sn=abc');
  assert.equal(canonical('https://a.org/job?spm=1&share_token=x'), 'https://a.org/job');
  assert.equal(canonical('https://career.ruc.edu.cn/#/recruit-detail?id=1'), 'https://career.ruc.edu.cn/#/recruit-detail?id=1');
  assert.equal(canonical('https://career.ruc.edu.cn/page#top'), 'https://career.ruc.edu.cn/page');
  assert.throws(() => canonical('file:///etc/passwd'));
  assert.throws(() => canonical('https://user:pass@example.org'));
});
test('RSS and Atom, entities, malformed XML', () => {
  assert.equal(parseFeed('<rss><channel><item><title>A &amp; B</title><link>https://a.org/</link><content:encoded><![CDATA[<p>招聘</p>]]></content:encoded></item></channel></rss>')[0].title, 'A & B');
  assert.equal(parseFeed('<feed><entry><title>A</title><link rel="alternate" href="https://a.org/"/><content>岗位</content></entry></feed>')[0].url, 'https://a.org/');
  assert.throws(() => parseFeed('<!DOCTYPE rss><rss/>'));
  assert.throws(() => parseFeed('<rss>'));
  assert.throws(() => parseFeed('<html/>'));
});
test('HTML main text and same-domain recruitment links; captcha rejected', () => {
  const page = parsePage('<html><title>校招</title><main>' + '招聘岗位说明'.repeat(30) + '</main><a href="/jobs">招聘</a><a href="https://other.org">招聘</a><script>secret</script></html>', 'https://a.org');
  assert.equal(page.links.length, 1); assert.ok(!page.text.includes('secret'));
  assert.throws(() => parsePage('<title>环境异常</title><body>' + 'x'.repeat(100) + '</body>', 'https://a.org'));
  assert.equal(classify('宣讲会'), 'event'); assert.equal(classify('2027届校招'), 'campus');
});
test('exact subscription match, missing and duplicate identities', () => {
  assert.equal(matchWechat({ data: { list: [{ mp_name: '交大就业', id: '1' }] } }, '交大就业').id, '1');
  assert.throws(() => matchWechat([{ name: '西南交大就业' }], '交大就业'), /MISSING/);
  assert.throws(() => matchWechat([{ name: '交大就业' }, { name: '交大就业' }], '交大就业'), /AMBIGUOUS/);
});
test('Beijing schedule catches up once and moves across midnight', () => {
  assert.equal(due(new Date('2026-11-18T00:00Z'), '08:00', undefined), true);
  assert.equal(due(new Date('2026-11-18T00:00Z'), '08:00', '2026-11-18'), false);
  assert.equal(due(new Date('2026-11-18T23:59Z'), '08:00', '2026-11-18'), false);
  assert.equal(due(new Date('2026-11-19T00:00Z'), '08:00', '2026-11-18'), true);
});
test('public-only network rejects local, metadata and mapped IPv6', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', '::ffff:127.0.0.1','100.64.0.1']) assert.equal(publicAddress(ip), false);
  assert.equal(publicAddress('8.8.8.8'), true);
  const network = createNetwork({ timeoutMs: 200, maxBytes: 1024, requestDelayMs: 0 });
  await assert.rejects(network.get('http://127.0.0.1/'), /NON_PUBLIC/);
  await assert.rejects(network.get('https://example.org', { trustedOrigin: 'http://localhost:8001' }), /CROSS_ORIGIN/);
});
test('network enforces robots before redirect target, body cap, timeout and secret redirect policy', async t => {
  let mode = 'robots'; const paths = [];
  t.mock.method(http, 'request', (url, _options, callback) => {
    paths.push(url.pathname);
    const req = new EventEmitter();
    req.destroy = error => { req.emit('error', error); req.emit('close'); };
    req.end = () => queueMicrotask(() => {
      if (mode === 'timeout') return;
      const res = new EventEmitter();
      res.statusCode = 200; res.headers = {};
      let body = 'x'.repeat(2000);
      if (mode === 'robots' && url.pathname === '/robots.txt') body = 'User-agent: *\nDisallow: /blocked';
      else if (mode === 'robots') { res.statusCode = 302; res.headers.location = '/blocked'; body = ''; }
      else if (mode === 'secret') { res.statusCode = 302; res.headers.location = 'http://8.8.4.4/'; body = ''; }
      callback(res); res.emit('data', Buffer.from(body)); res.emit('end'); req.emit('close');
    }); return req;
  });
  const network = createNetwork({timeoutMs:50,maxBytes:1024,requestDelayMs:0});
  await assert.rejects(network.page('http://8.8.8.8/start'), /ROBOTS_DENIED/);
  assert.deepEqual(paths, ['/robots.txt','/start']);
  mode='size'; await assert.rejects(network.get('http://8.8.8.8/'), /BODY_LIMIT/);
  mode='secret'; await assert.rejects(network.get('http://8.8.8.8/', {headers:{Authorization:'test'}}), /AUTH_REDIRECT/);
  mode='timeout'; await assert.rejects(network.get('http://8.8.8.8/'), /REQUEST_TIMEOUT/);
});
test('missing providers are blocked per source, rather than success with zero', async () => {
  const config = await loadConfig();
  config.sources = [
    { type: 'wechat', name: '贵州人才博览会' },
    { type: 'wechat', name: '交大就业' },
    { type: 'wechat', name: '国资小新' },
  ];
  const report = await collect(config, {}, {}, {});
  assert.equal(report.length, 4); assert.ok(report.every(r => r.status === 'blocked'));
});
test('target profiles validate, expand queries and reject invalid input', () => {
  const target = normalizeTarget({ region: '贵州', industry: '大数据' });
  assert.equal(target.id, '贵州|大数据');
  assert.equal(target.freshness, 'pm'); assert.equal(target.freshnessDays, 30); assert.equal(target.minRelevance, 2);
  assert.deepEqual(targetQueries(target, 2026).slice(0, 2), [
    '贵州 大数据 2027届 校园招聘', '贵州 大数据 校园招聘 2026',
  ]);
  assert.equal(normalizeTarget({ industry: '制造' }).id, '制造');
  assert.deepEqual(targetQueries(normalizeTarget({ region: '贵阳', queries: ['{region} 校招'] }), 2026), ['贵阳 校招']);
  assert.throws(() => normalizeTarget({}), /TARGET_REQUIRED/);
  assert.throws(() => normalizeTarget({ region: 'x'.repeat(41) }), /INVALID_TARGET_NAME/);
  assert.throws(() => normalizeTarget({ region: '贵州', keywords: Array(11).fill('a') }), /INVALID_TARGET_KEYWORDS/);
  assert.throws(() => normalizeTarget({ region: '贵州', freshness: 'px' }), /INVALID_TARGET_FRESHNESS/);
  assert.throws(() => normalizeTarget({ region: '贵州', freshnessDays: 0 }), /INVALID_TARGET_DAYS/);
  assert.throws(() => normalizeTarget({ region: '贵州', minRelevance: 6 }), /INVALID_TARGET_RELEVANCE/);
});
test('target relevance weights title, body, keywords and campus wording', () => {
  const target = normalizeTarget({ region: '贵州', industry: '大数据' });
  assert.equal(relevance({ title: '贵州大数据校园招聘', text: '岗位' }, target), 5);
  assert.equal(relevance({ title: '校园招聘', text: '贵州大数据岗位' }, target), 3);
  assert.equal(relevance({ title: '无关公告', text: '普通文章' }, target), 0);
  const keyword = normalizeTarget({ region: '贵州', keywords: ['贵阳', '贵安'] });
  assert.equal(relevance({ title: '贵阳贵安招聘', text: '无' }, keyword), 2);
});
test('published dates are parsed from ISO, RFC822 and Chinese text, invalid or future rejected', () => {
  const now = new Date('2026-11-22T00:00:00Z');
  assert.equal(parseDate('2026-11-20T10:00:00+08:00', now), '2026-11-20T02:00:00.000Z');
  assert.equal(parseDate('Thu, 20 Nov 2026 10:00:00 GMT', now), '2026-11-20T10:00:00.000Z');
  assert.equal(parseDate('2026年11月20日', now), '2026-11-20T00:00:00.000Z');
  assert.equal(parseDate('not a date', now), null);
  assert.equal(parseDate('2027-01-01', now), null);
  assert.equal(parseDate('2010-01-01', now), null);
  assert.equal(freshnessOf('2026-11-01T00:00:00Z', now, 30), 'fresh');
  assert.equal(freshnessOf('2026-09-01T00:00:00Z', now, 30), 'stale');
  assert.equal(freshnessOf(null, now, 30), 'unknown');
});
test('page date is read before scripts are stripped', () => {
  const page = parsePage('<html><head><script type="application/ld+json">{"datePublished":"2026-11-20T08:00:00+08:00"}</script></head><body><main>' + '校园招聘岗位说明'.repeat(20) + '</main></body></html>', 'https://a.org');
  assert.equal(page.publishedAt, '2026-11-20T00:00:00.000Z');
});
test('dedup normalizes content, source suffixes and years', () => {
  assert.equal(contentFingerprint('标 题', '正文 A,B'), contentFingerprint('标题', '正文AB'));
  assert.equal(sameTitle('2027届贵州省大数据产业校园招聘公告 | 贵州大学就业网', '2027届贵州省大数据产业校园招聘公告 - 微信公众号'), true);
  assert.equal(sameTitle('2027届贵州省大数据产业校园招聘公告', '2026届贵州省大数据产业校园招聘公告'), false);
  assert.equal(sameTitle('完全不同的招聘信息公告', '另一家公司的岗位说明'), false);
  assert.ok(headSimilarity('贵州大数据校园招聘公告 岗位说明'.repeat(10), '贵州大数据校园招聘公告 岗位说明'.repeat(10)) > 0.99);
  assert.ok(headSimilarity('贵州大数据校园招聘公告'.repeat(10), '完全无关的技术文章'.repeat(10)) < 0.2);
});
test('config loads normalized targets and rejects empty target entries', async () => {
  const base = await loadConfig();
  const directory = await mkdtemp(join(tmpdir(), 'collection-config-'));
  const file = join(directory, 'collection.json');
  try {
    await writeFile(file, JSON.stringify({ ...base, targets: [{ region: '贵州', industry: '大数据' }] }));
    const loaded = await loadConfig(file);
    assert.equal(loaded.targets[0].id, '贵州|大数据');
    assert.equal(loaded.targets[0].freshness, 'pm');
    await writeFile(file, JSON.stringify({ ...base, targets: [{}] }));
    await assert.rejects(loadConfig(file), /TARGET_REQUIRED/);
    await writeFile(file, JSON.stringify({ ...base, sources: [
      { type: 'sitemap', url: 'https://example.org/sitemap.xml', urlPattern: '招聘|校招' },
      { type: 'api', url: 'https://example.org/api', itemsPath: 'data.items' },
    ] }));
    const connectors = await loadConfig(file);
    assert.equal(connectors.sources.length, 2);
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'sitemap', url: 'https://example.org/sitemap.xml', urlPattern: '[' }] }));
    await assert.rejects(loadConfig(file), /INVALID_SOURCE_PATTERN/);
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'api', url: 'https://example.org/api',
      pagination: { mode: 'page', maxPages: 0 } }] }));
    await assert.rejects(loadConfig(file), /INVALID_SOURCE_PAGINATION/);
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'inbox', name: 'forward', dir: 'data/inbox' }] }));
    assert.equal((await loadConfig(file)).sources[0].type, 'inbox');
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'inbox', name: 'forward' }] }));
    await assert.rejects(loadConfig(file), /INVALID_SOURCES/);
    await writeFile(file, JSON.stringify({ ...base, freshnessDays: 0 }));
    await assert.rejects(loadConfig(file), /INVALID_FRESHNESS_DAYS/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('inbox cursor advances and rejects invalid lines', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'collection-inbox-'));
  try {
    await writeFile(join(directory, 'a.jsonl'), [
      JSON.stringify({ url: 'https://a.org/1', title: 't', text: 'x'.repeat(100) }),
      'not json',
      JSON.stringify({ url: 'https://a.org/2', title: 't', text: 'y'.repeat(100) }),
    ].join('\n') + '\n');
    const first = await readInbox(directory, {}, 1);
    assert.equal(first.items.length, 1); assert.equal(first.items[0].url, 'https://a.org/1');
    assert.equal(first.truncated, true);
    const second = await readInbox(directory, first.cursor, 10);
    assert.equal(second.items.length, 1); assert.equal(second.items[0].url, 'https://a.org/2');
    assert.equal(second.errors[0], 'INVALID_INBOX_LINE');
    assert.equal(second.cursor.lines['a.jsonl'], 3);
    const third = await readInbox(directory, second.cursor, 10);
    assert.equal(third.items.length, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('sitemap and JSON API parsing', () => {  const sitemap = parseSitemap('<urlset><url><loc>https://a.org/jobs/1</loc></url><url><loc>https://a.org/news</loc></url></urlset>');
  assert.deepEqual(sitemap.urls, ['https://a.org/jobs/1', 'https://a.org/news']);
  assert.equal(sitemap.sitemaps.length, 0);
  const index = parseSitemap('<sitemapindex><sitemap><loc>https://a.org/sitemap-1.xml</loc></sitemap></sitemapindex>');
  assert.deepEqual(index.sitemaps, ['https://a.org/sitemap-1.xml']);
  assert.throws(() => parseSitemap('<!DOCTYPE urlset><urlset/>'), /INVALID_SITEMAP/);
  assert.throws(() => parseSitemap('<html/>'), /INVALID_SITEMAP/);

  const api = parseApi({ data: { items: [
    { link: 'https://a.org/1', name: '贵州大数据校园招聘', content: '<p>' + '岗位说明'.repeat(30) + '</p>', publishedAt: '2026-11-20' },
    { link: 'https://a.org/2', name: '无正文' },
  ] } }, { itemsPath: 'data.items', urlField: 'link', titleField: 'name', bodyField: 'content' });
  assert.equal(api.length, 2);
  assert.equal(api[0].title, '贵州大数据校园招聘');
  assert.equal(api[0].hasContent, true);
  assert.equal(api[0].publishedAt, '2026-11-20T00:00:00.000Z');
  assert.equal(api[1].hasContent, false);
  assert.throws(() => parseApi({ data: {} }), /INVALID_API_RESPONSE/);
  const templated = parseApi({ data: { list: [{ job_id: '123', job_name: '岗位', company_name: '公司', contents: '<p>' + '说明'.repeat(50) + '</p>' }] } },
    { itemsPath: 'data.list', urlTemplate: 'https://example.org/job/{job_id}',
      titleTemplate: '{job_name} - {company_name}', bodyField: 'contents' });
  assert.equal(templated[0].url, 'https://example.org/job/123');
  assert.equal(templated[0].title, '岗位 - 公司');
});
