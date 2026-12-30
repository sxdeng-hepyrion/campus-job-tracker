import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAMPUS_SITE_IDS, CAMPUS_SITES, collectCampusSource, loadCampusTemplates } from '../server/collection/campus/index.js';
import { collectWithTemplate } from '../server/collection/campus/template.js';
import { selectFeeds, keptInWindow, toIso } from '../server/collection/campus/util.js';
import { canonical } from '../server/collection/parse.js';
import { loadConfig } from '../server/collection/cli.js';

const NOW = new Date('2026-12-14T12:00:00Z');
const SINCE = new Date(+NOW - 30 * 86400000);
const recent = '2026-12-10T02:00:00Z';
const old = '2026-10-01T02:00:00Z';
const bodyText = '<p>' + '校园招聘岗位说明与报名方式。'.repeat(20) + '</p>';
const recentSeconds = Math.floor(Date.parse(recent) / 1000);
const oldSeconds = Math.floor(Date.parse(old) / 1000);

function fakeNetwork(handler) {
  const calls = [];
  return {
    calls,
    async get(url, options = {}) {
      calls.push({ url: String(url), ...options });
      const value = await handler(String(url), options);
      if (value && typeof value === 'object' && typeof value.status === 'number' && typeof value.body === 'string') {
        return value;
      }
      return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
    },
    async checkPublic() {},
  };
}

function formOf(options) {
  return new URLSearchParams(typeof options.body === 'string' ? options.body : '');
}

test('campus templates enable five schools, freeze WeChat and keep the 30-day window', async () => {
  const config = await loadConfig();
  const sites = config.sources.filter(source => source.type === 'campus').map(source => source.site).sort();
  assert.deepEqual(sites, [...CAMPUS_SITE_IDS].sort());
  assert.equal(sites.length, 5);
  assert.ok(sites.includes('ruc'));
  assert.ok(config.sources.filter(source => source.type === 'wechat').every(source => source.enabled === false));
  assert.equal(config.search.queries.some(query => query.includes('mp.weixin.qq.com')), false);
  assert.equal(config.freshnessDays, 30);
  assert.deepEqual(CAMPUS_SITES.fudan.feeds.map(feed => feed.key).sort(),
    ['enroll-enterprise', 'enroll-institution', 'enroll-public', 'important', 'news', 'public']);
});

test('campus source config rejects unknown sites and malformed adapter options', async () => {
  const base = await loadConfig();
  const directory = await mkdtemp(join(tmpdir(), 'campus-config-'));
  const file = join(directory, 'collection.json');
  try {
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'campus', site: 'unknown', url: 'https://example.org/' }] }));
    await assert.rejects(loadConfig(file), /INVALID_SOURCES/);
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'campus', site: 'fudan', url: 'https://example.org/', feeds: ['BAD KEY'] }] }));
    await assert.rejects(loadConfig(file), /INVALID_SOURCE_CAMPUS/);
    await writeFile(file, JSON.stringify({ ...base, sources: [{ type: 'campus', site: 'fudan', url: 'https://example.org/', maxPages: 0 }] }));
    await assert.rejects(loadConfig(file), /INVALID_SOURCE_CAMPUS/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('campus date helpers treat naive site timestamps as Beijing time and filter the window', () => {
  assert.equal(toIso('2026-12-10', NOW), '2026-12-09T16:00:00.000Z');
  assert.equal(toIso('2026-12-10 08:30:00', NOW), '2026-12-10T00:30:00.000Z');
  assert.equal(keptInWindow(recent, SINCE, NOW), '2026-12-10T02:00:00.000Z');
  assert.equal(keptInWindow(old, SINCE, NOW), null);
  assert.throws(() => selectFeeds({ feeds: ['not-a-feed'] }, CAMPUS_SITES.fudan.feeds), /UNKNOWN_CAMPUS_FEED/);
});

test('Fudan article template authenticates, filters by addtime, fetches detail and builds public URL', async () => {
  const feed = CAMPUS_SITES.fudan.feeds.find(item => item.key === 'news');
  const network = fakeNetwork((url, options) => {
    const path = new URL(url).pathname;
    if (path === '/mobile.php/wx/getselock') {
      return { code: 0, data: { lock: 'lock-1', expTime: Math.floor(Date.now() / 1000) + 3600 } };
    }
    if (path === '/mobile.php/Article/getlist') {
      const form = formOf(options);
      assert.equal(form.get('school_id'), '5f431052-b4af-0969-a37a-955f7903c8d5');
      assert.equal(form.get('cate_id'), feed.list.body.cate_id);
      return { code: 0, data: { list: [
        { id: 'a1', title: '近期招聘公告', addtime: recentSeconds },
        { id: 'a2', title: '旧招聘公告', addtime: oldSeconds },
      ] } };
    }
    if (path === '/mobile.php/Article/detail') {
      const form = formOf(options);
      if (form.get('id') === 'a1') return { code: 0, data: { title: '近期招聘公告', content: bodyText } };
      throw new Error('DETAIL_SHOULD_NOT_BE_FETCHED_FOR_OLD_ITEM');
    }
    throw new Error('UNEXPECTED_REQUEST:' + path);
  });
  const result = await collectCampusSource(
    { site: 'fudan', feeds: ['news'] },
    { network, now: NOW, since: SINCE, maxItems: 10, existingUrls: new Set() },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, '近期招聘公告');
  assert.equal(result.items[0].publishedAt, '2026-12-10T02:00:00.000Z');
  assert.equal(result.items[0].url, canonical('https://career.fudan.edu.cn/News/newsXiang.html?cateid=' + feed.list.body.cate_id + '&id=a1'));
  assert.ok(result.items[0].text.length >= 80);
  const listCall = network.calls.find(call => call.url.includes('/Article/getlist'));
  assert.equal(listCall.headers.auth, 'lock-1');
  assert.equal(listCall.headers.token, '');
  const detailCall = network.calls.find(call => call.url.includes('/Article/detail'));
  assert.equal(detailCall.headers.auth, 'lock-1');
});

test('Fudan enrollment template stores remarks and uses the canonical public detail URL', async () => {
  const feed = CAMPUS_SITES.fudan.feeds.find(item => item.key === 'enroll-enterprise');
  const network = fakeNetwork((url, options) => {
    const path = new URL(url).pathname;
    if (path === '/mobile.php/wx/getselock') {
      return { code: 0, data: { lock: 'lock-1', expTime: Math.floor(Date.now() / 1000) + 3600 } };
    }
    if (path === '/mobile.php/enrollment/getlist') {
      const form = formOf(options);
      assert.equal(form.get('type'), feed.list.body.type);
      return { code: 0, data: { list: [{ id: 'e1', title: '某公司校招公告', addtime: recentSeconds, remarks: 'short' }] } };
    }
    if (path === '/mobile.php/enrollment/detail') {
      return { code: 0, data: { remarks: bodyText } };
    }
    throw new Error('UNEXPECTED_REQUEST:' + path);
  });
  const result = await collectCampusSource(
    { site: 'fudan', feeds: ['enroll-enterprise'] },
    { network, now: NOW, since: SINCE, maxItems: 10, existingUrls: new Set() },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].url, canonical('https://career.fudan.edu.cn/Zhaopin/xiaozhao.html?type=1&id=e1'));
  assert.ok(result.items[0].text.length >= 80);
});

test('SJTU news template paginates within the anonymous page limit and fetches detail data', async () => {
  const network = fakeNetwork((url, options) => {
    const path = new URL(url).pathname;
    if (path === '/career/news/search/tzgg') {
      const form = formOf(options);
      assert.equal(form.get('pageSize'), '10');
      return { code: 200, data: { total: '1', list: [
        { newsId: 'n1', newsTitle: '关于就业工作的通知', newsType: 'tzgg', releaseDate: '2026-12-10', newsContent: null },
      ] } };
    }
    if (path === '/career/news/data/tzgg/n1') {
      return { code: 200, data: { newsContent: bodyText } };
    }
    throw new Error('UNEXPECTED_REQUEST:' + path);
  });
  const result = await collectCampusSource(
    { site: 'sjtu', feeds: ['tzgg'] },
    { network, now: NOW, since: SINCE, maxItems: 10, existingUrls: new Set() },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].url, 'https://www.job.sjtu.edu.cn/career/news/view/tzgg/n1');
  assert.equal(result.items[0].publishedAt, '2026-12-09T16:00:00.000Z');
  const detailCall = network.calls.find(call => call.url.includes('/news/data/'));
  assert.equal(detailCall.method, 'POST');
  assert.equal(detailCall.headers['x-requested-with'], 'XMLHttpRequest');
});

test('SJTU template reports anonymous login gating instead of pretending it collected zero', async () => {
  const network = fakeNetwork(url => {
    if (new URL(url).pathname === '/career/news/search/zpgg') return { code: 403, message: '需要登录' };
    throw new Error('UNEXPECTED_REQUEST');
  });
  const result = await collectCampusSource(
    { site: 'sjtu', feeds: ['zpgg'] },
    { network, now: NOW, since: SINCE, maxItems: 10, existingUrls: new Set() },
  );
  assert.equal(result.items.length, 0);
  assert.ok(result.errors.includes('LOGIN_REQUIRED'));
  assert.equal(result.feeds[0].status, 'failed');
});

test('ZJU template sends a server-side date window and stores detail content', async () => {
  const network = fakeNetwork((url, options) => {
    const path = new URL(url).pathname;
    if (path === '/web/wsjysc/lbxq/getTzggPageList') {
      const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
      assert.equal(body.lmid, CAMPUS_SITES.zju.feeds.find(item => item.key === 'recruit').params.lmid);
      assert.equal(body.kssj, '2026-11-14');
      assert.equal(body.jssj, '2026-12-14');
      assert.equal(body.current, 1);
      return { success: true, code: 200, result: { total: 2, records: [
        { xwid: 'z1', xwbt: '近期招聘公告', fbsj: '2026-12-03' },
        { xwid: 'z2', xwbt: '旧招聘公告', fbsj: '2026-10-01' },
      ] } };
    }
    if (path === '/web/wsjysc/lbxq/getTzggxq/z1') {
      return { success: true, code: 200, result: { xwbt: '近期招聘公告', xwnr: bodyText } };
    }
    throw new Error('UNEXPECTED_REQUEST:' + path);
  });
  const result = await collectCampusSource(
    { site: 'zju', feeds: ['recruit'] },
    { network, now: NOW, since: SINCE, maxItems: 10, existingUrls: new Set() },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].publishedAt, '2026-12-02T16:00:00.000Z');
  assert.equal(result.items[0].url, 'https://www.career.zju.edu.cn/notification/detail?xwid=z1');
});

test('NJU templates read published information and recruitment announcements from public APIs', async () => {
  const network = fakeNetwork(url => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/career/content/informations') {
      assert.equal(parsed.searchParams.get('type'), 'NEWS');
      return { content: [
        { id: 'i1', title: '近期就业资讯', type: 'NEWS', status: 'PUBLISHED', publishedAt: '2026-12-11 00:00:00', content: bodyText },
        { id: 'i2', title: '旧就业资讯', type: 'NEWS', status: 'PUBLISHED', publishedAt: '2026-10-01 00:00:00', content: bodyText },
      ], page: { totalElements: 2, totalPages: 1 } };
    }
    if (parsed.pathname === '/api/career/job/recruitments') {
      return { content: [{ id: 'r1', theme: '某公司2027届校园招聘', status: 'PUBLISHED', applyAt: '2026-12-02 09:41:02', intro: bodyText }], page: { totalElements: 1, totalPages: 1 } };
    }
    throw new Error('UNEXPECTED_REQUEST:' + parsed.pathname);
  });
  const result = await collectCampusSource(
    { site: 'nju', feeds: ['news', 'recruitments'] },
    { network, now: NOW, since: SINCE, maxItems: 10, existingUrls: new Set() },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 2);
  assert.equal(result.items.find(item => item.feed === 'news').url, 'https://job.nju.edu.cn/career/info/i1');
  assert.equal(result.items.find(item => item.feed === 'recruitments').url, 'https://job.nju.edu.cn/career/jobs-v2?recruitmentId=r1');
});

test('RUC template filters external links, preserves hash routes and batches known URL checks', async () => {
  const knownInputs = [];
  const network = fakeNetwork((url, options) => {
    const path = new URL(url).pathname;
    if (path === '/open/api/v1/posts') {
      const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
      assert.equal(body.category, 'pc95');
      return { code: 0, data: { total: 3, records: [
        { postId: 'local-1', title: '招聘公告一', publishTime: '2026-12-10 10:00:00', sourceFlagValue: 'local_station' },
        { postId: 'external-1', title: '公众号文章', publishTime: '2026-12-10 11:00:00', sourceFlagValue: 'external_source' },
        { postId: 'old-1', title: '旧公告', publishTime: '2026-10-01 10:00:00', sourceFlagValue: 'local_station' },
      ] } };
    }
    if (path === '/open/api/v1/posts/show') {
      const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
      assert.equal(body.post_id, 'local-1');
      assert.equal(body.category, 'pc95');
      return { code: 0, data: { title: '招聘公告一', content: bodyText } };
    }
    throw new Error('UNEXPECTED_REQUEST:' + path);
  });
  const result = await collectCampusSource(
    { site: 'ruc', feeds: ['recruit'] },
    {
      network, now: NOW, since: SINCE, maxItems: 10,
      knownUrls: async urls => {
        knownInputs.push(...urls);
        return new Set();
      },
    },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].url, 'https://career.ruc.edu.cn/#/recruit-detail?id=local-1');
  assert.equal(result.items[0].publishedAt, '2026-12-10T02:00:00.000Z');
  assert.equal(result.skippedFiltered, 1);
  assert.deepEqual(knownInputs, ['https://career.ruc.edu.cn/#/recruit-detail?id=local-1']);
  assert.equal(network.calls.filter(call => call.url.includes('/open/api/v1/posts/show')).length, 1);
});

test('a new school is a JSON template and existing DB URLs are skipped before detail download', async () => {
  const template = {
    id: 'demo',
    name: 'Demo University',
    baseUrl: 'https://demo.edu.cn/',
    feeds: [{
      key: 'all',
      name: '全部公告',
      titleField: 'title',
      dateField: 'date',
      urlTemplate: '/article/{id}',
      list: {
        url: '/api/list',
        method: 'GET',
        itemsPath: 'items',
        totalPath: 'total',
        page: { param: 'page', in: 'query', start: 1, sizeParam: 'size', size: 10, maxPages: 1 },
      },
      detail: {
        url: '/api/detail',
        method: 'GET',
        query: { id: '{id}' },
        contentPaths: ['data.content'],
      },
    }],
  };
  const directory = await mkdtemp(join(tmpdir(), 'campus-template-'));
  try {
    await writeFile(join(directory, 'demo.json'), JSON.stringify(template));
    const loaded = await loadCampusTemplates(directory);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, 'demo');
    const network = fakeNetwork((url, options) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/api/list') {
        assert.equal(parsed.searchParams.get('page'), '1');
        assert.equal(parsed.searchParams.get('size'), '10');
        return { total: 2, items: [
          { id: 'new', title: '新文章', date: recent },
          { id: 'known', title: '已入库文章', date: recent },
        ] };
      }
      if (parsed.pathname === '/api/detail') {
        assert.equal(parsed.searchParams.get('id'), 'new');
        return { data: { content: bodyText } };
      }
      throw new Error('UNEXPECTED_REQUEST:' + parsed.pathname);
    });
    const existingUrls = new Set(['https://demo.edu.cn/article/known']);
    const result = await collectWithTemplate(
      loaded[0],
      { feeds: ['all'] },
      { network, now: NOW, since: SINCE, maxItems: 10, existingUrls },
    );
    assert.deepEqual(result.errors, []);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].url, 'https://demo.edu.cn/article/new');
    assert.equal(result.skippedExisting, 1);
    assert.equal(network.calls.some(call => call.url.includes('known')), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function orderedTemplate(confirm = 3) {
  return {
    id: 'ordered',
    name: 'Ordered University',
    baseUrl: 'https://ordered.edu.cn/',
    incremental: { stopOnKnown: true, confirm },
    feeds: [{
      key: 'all',
      name: '全部公告',
      titleField: 'title',
      dateField: 'date',
      urlTemplate: '/article/{id}',
      list: {
        url: '/api/list',
        method: 'GET',
        itemsPath: 'items',
        totalPath: 'total',
        page: { param: 'page', in: 'query', start: 1, sizeParam: 'size', size: 5, maxPages: 3 },
      },
      detail: {
        url: '/api/detail',
        method: 'GET',
        query: { id: '{id}' },
        contentPaths: ['data.content'],
      },
    }],
  };
}

test('ordered incremental stops after a known item and three confirmed known successors', async () => {
  const template = orderedTemplate(3);
  const network = fakeNetwork((url, options) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/list') {
      assert.equal(parsed.searchParams.get('page'), '1');
      return { total: 10, items: ['k1', 'k2', 'k3', 'k4', 'new-after-known'].map(id => ({
        id, title: id, date: recent,
      })) };
    }
    throw new Error('DETAIL_SHOULD_NOT_BE_FETCHED');
  });
  const known = new Set(['https://ordered.edu.cn/article/k1', 'https://ordered.edu.cn/article/k2',
    'https://ordered.edu.cn/article/k3', 'https://ordered.edu.cn/article/k4']);
  const result = await collectWithTemplate(
    template,
    {},
    { network, now: NOW, since: SINCE, maxItems: 10, knownUrls: async urls => new Set(urls.filter(url => known.has(url))) },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 0);
  assert.equal(result.skippedExisting, 4);
  assert.equal(result.feeds[0].incrementalStopped, true);
  assert.equal(network.calls.filter(call => call.url.includes('/api/list')).length, 1);
  assert.equal(network.calls.some(call => call.url.includes('/api/detail')), false);
});

test('ordered incremental continues when the three following items are not all known', async () => {
  const template = orderedTemplate(3);
  const network = fakeNetwork((url, options) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/list') {
      const page = parsed.searchParams.get('page');
      if (page === '1') {
        return { total: 10, items: ['k1', 'k2', 'k3', 'new1', 'new2'].map(id => ({ id, title: id, date: recent })) };
      }
      return { total: 10, items: [] };
    }
    if (parsed.pathname === '/api/detail') {
      const id = parsed.searchParams.get('id');
      if (!id.startsWith('new')) throw new Error('UNEXPECTED_DETAIL:' + id);
      return { data: { content: bodyText } };
    }
    throw new Error('UNEXPECTED_REQUEST:' + parsed.pathname);
  });
  const known = new Set(['https://ordered.edu.cn/article/k1', 'https://ordered.edu.cn/article/k2',
    'https://ordered.edu.cn/article/k3']);
  const result = await collectWithTemplate(
    template,
    {},
    { network, now: NOW, since: SINCE, maxItems: 10, knownUrls: async urls => new Set(urls.filter(url => known.has(url))) },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.items.length, 2);
  assert.equal(result.feeds[0].incrementalStopped, false);
  assert.equal(network.calls.filter(call => call.url.includes('/api/list')).length, 2);
  assert.equal(network.calls.filter(call => call.url.includes('/api/detail')).length, 2);
});
