import { canonical, hash, matchWechat, parseApi, parseFeed, parsePage, parseSitemap, pathValue } from './parse.js';
import { readInbox } from './inbox.js';
import { webUrl } from './network.js';
import { activeSources, defaultInterval, ensureTarget, finishSourceResult, saveArticle, saveTargetHit, sourceLabel, startSourceRun, syncConfigSources, syncDiscoverySource } from './store.js';
import { freshnessOf, relevance, targetQueries } from './target.js';
import { collectCampusSource } from './campus/index.js';
import { errorCode } from './errors.js';

export { errorCode };
const RECRUIT_URL = /招聘|校招|校园|应届|宣讲|人才|job|career|zhaopin|campus/i;
export async function collect(config, db, network, env = process.env, now = new Date(), options = {}) {
  const reports = []; const seen = new Set(); let saved = 0;
  const freshnessStats = new Map();
  const persistent = typeof db.query === 'function';
  if (persistent) { await syncConfigSources(db, config.sources); await syncDiscoverySource(db, config.search); }
  const sources = persistent ? await activeSources(db) : config.sources.filter(source => source.enabled !== false);
  const dueIds = persistent && options.onlyDue
    ? new Set((await db.query(`SELECT id FROM collection_sources WHERE enabled AND next_run_at <= now()`)).rows.map(row => row.id))
    : null;
  const year = new Date(+now + 8 * 3600000).getUTCFullYear();
  const persist = async (article, source) => {
    const url = canonical(article.url);
    if (article.text.length < 80) throw new Error('CONTENT_UNAVAILABLE');
    if (!seen.has(url) && saved >= config.limits.maxArticles) throw new Error('ARTICLE_BUDGET');
    article.freshness = freshnessOf(article.publishedAt, now, config.freshnessDays ?? 30);
    article.saved = await saveArticle(db, { ...article, url }, source);
    const counts = freshnessStats.get(source) ?? { fresh: 0, stale: 0, unknown: 0 };
    counts[article.freshness] += 1; freshnessStats.set(source, counts);
    if (!seen.has(url)) { seen.add(url); saved++; }
  };
  async function fetchPage(url, cache) {
    const response = await network.page(url, 0, cache?.etag, cache?.lastModified);
    if (response.status === 304) return { notModified: true, url: response.url };
    const type = response.headers?.['content-type'] ?? '';
    if (type && !/html|text\/plain/i.test(type)) throw new Error('UNSUPPORTED_CONTENT');
    const article = parsePage(response.body, response.url);
    article.cache = { etag: response.headers?.etag ?? null, lastModified: response.headers?.['last-modified'] ?? null,
      listHash: hash(response.body) };
    return article;
  }
  async function webpage(url, source, cache) {
    const article = await fetchPage(url, cache);
    if (article.notModified) return article;
    await persist(article, source); return article;
  }
  async function feed(url, source, trustedOrigin, cache) {
    const response = trustedOrigin
      ? await network.get(url, { trustedOrigin, etag: cache?.etag, lastModified: cache?.lastModified })
      : await network.page(url, 0, cache?.etag, cache?.lastModified);
    if (response.status === 304) return { count: 0, errors: [], notModified: true, cache: { etag: cache?.etag, lastModified: cache?.lastModified } };
    if (response.status !== 200) throw new Error('FEED_HTTP_FAILED');
    const entries = parseFeed(response.body); let count = 0; const errors = [];
    for (const item of entries.slice(0, config.limits.maxArticles)) {
      try {
        // Public article URLs must never point into the trusted service/private network.
        if (trustedOrigin && webUrl(item.url).origin === trustedOrigin) throw new Error('INVALID_ARTICLE_URL');
        if (trustedOrigin && item.hasContent && item.text.length >= 80) {
          await network.checkPublic(item.url);
          await persist(item, source);
        } else await webpage(item.url, source);
        count++;
      } catch (error) { errors.push(errorCode(error)); }
    }
    return { count, errors, truncated: entries.length > config.limits.maxArticles,
      cache: { etag: response.headers?.etag ?? null, lastModified: response.headers?.['last-modified'] ?? null,
        listHash: hash(response.body) } };
  }
  async function search(query, label, target, roots) {
    const stats = { count: 0, discovered: 0, unique: 0, duplicate: 0, filtered: 0, fresh: 0, stale: 0, unknown: 0, errors: [] };
    for (let page = 0; page < config.search.pages; page++) {
      const url = new URL('https://api.search.brave.com/res/v1/web/search');
      url.search = new URLSearchParams({ q: query, count: config.search.count, offset: page,
        freshness: target?.freshness ?? config.search.freshness ?? 'pm' });
      const response = await network.get(url.href, { headers: { 'X-Subscription-Token': env.BRAVE_SEARCH_API_KEY, Accept: 'application/json' } });
      if (response.status !== 200) throw new Error('SEARCH_HTTP_' + response.status);
      const data = JSON.parse(response.body);
      if (!Array.isArray(data.web?.results)) throw new Error('SEARCH_RESPONSE_CHANGED');
      for (const row of data.web.results) {
        try {
          const link = canonical(row.url);
          await db.query(`INSERT INTO collection_candidates(domain,url,query,source_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
            [new URL(link).hostname, link, query, target ? 'target:' + target.id : 'search:discovery']);
          stats.discovered++;
          const article = await fetchPage(link);
          if (!target) { await persist(article, label); stats.count++; continue; }
          const score = relevance(article, target);
          if (score < target.minRelevance) { stats.filtered++; continue; }
          await persist(article, label);
          await saveTargetHit(db, target, article, query, score);
          stats.count++;
          const root = article.saved.duplicateOf ?? article.saved.id;
          if (roots.has(root)) stats.duplicate++;
          else { roots.add(root); stats.unique++; stats[freshnessOf(article.publishedAt, now, target.freshnessDays)]++; }
        } catch (error) { stats.errors.push(errorCode(error)); }
      }
      if (data.query?.more_results_available === false || data.web.results.length < config.search.count) break;
    }
    return stats;
  }
  // Targeted searches run before broad collection so their article budget cannot be consumed by seeds.
  if (options.targets !== false) for (const target of config.targets ?? []) {
    if (!env.BRAVE_SEARCH_API_KEY) {
      reports.push({ source: 'target:' + target.id, status: 'blocked', count: 0, error: 'SEARCH_NOT_CONFIGURED' }); continue;
    }
    try {
      await ensureTarget(db, target);
      const totals = { count: 0, discovered: 0, unique: 0, duplicate: 0, filtered: 0, fresh: 0, stale: 0, unknown: 0, errors: [] };
      const roots = new Set();
      for (const query of targetQueries(target, year)) {
        try {
          const result = await search(query, 'target:' + target.id, target, roots);
          for (const key of ['count', 'discovered', 'unique', 'duplicate', 'filtered', 'fresh', 'stale', 'unknown']) totals[key] += result[key];
          totals.errors.push(...result.errors);
        } catch (error) { totals.errors.push(errorCode(error)); }
      }
      reports.push({ source: 'target:' + target.id, status: totals.errors.length ? 'partial' : 'ok', ...totals });
    } catch (error) {
      reports.push({ source: 'target:' + target.id, status: 'failed', count: 0, error: errorCode(error) });
    }
  }
  if (options.sources !== false) for (const source of sources) {
    if (options.onlyTypes && !options.onlyTypes.includes(source.type)) continue;
    const label = sourceLabel(source);
    if (dueIds && !dueIds.has(label)) continue;
    const runId = persistent ? await startSourceRun(db, label) : null;
    const cacheRow = persistent
      ? (await db.query('SELECT etag,last_modified,list_hash FROM collection_sources WHERE id=$1', [label])).rows[0] ?? null
      : null;
    const cache = cacheRow
      ? { etag: cacheRow.etag, lastModified: cacheRow.last_modified, listHash: cacheRow.list_hash }
      : null;
    let row;
    try {
      let result;
      if (source.type === 'wechat') {
        if (!env.WERSS_BASE_URL || !env.WERSS_ACCESS_KEY || !env.WERSS_SECRET_KEY) throw new Error('WERSS_NOT_CONFIGURED');
        const base = webUrl(env.WERSS_BASE_URL); const trustedOrigin = base.origin;
        const headers = { Authorization: `AK-SK ${env.WERSS_ACCESS_KEY}:${env.WERSS_SECRET_KEY}` };
        const specResponse = await network.get(new URL('/api/openapi.json', base).href, { trustedOrigin });
        if (specResponse.status !== 200) throw new Error('WERSS_SCHEMA_FAILED');
        const spec = JSON.parse(specResponse.body);
        const paths = Object.keys(spec.paths ?? {}).filter(path => path.endsWith('/mps') && spec.paths[path].get);
        if (paths.length !== 1) throw new Error('WERSS_RESPONSE_CHANGED');
        const listUrl = new URL(paths[0], base);
        listUrl.search = new URLSearchParams({ kw: source.name, limit: '100' });
        const listResponse = await network.get(listUrl.href, { trustedOrigin, headers });
        if (listResponse.status !== 200) throw new Error('WERSS_AUTH_OR_SERVICE_FAILED');
        const payload = JSON.parse(listResponse.body);
        if (payload.code !== 0) throw new Error('WERSS_AUTH_OR_SERVICE_FAILED');
        if (payload.data?.total > 100) throw new Error('AMBIGUOUS_SUBSCRIPTION');
        const row = matchWechat(payload, source.name);
        if (row.status !== 1) throw new Error('SUBSCRIPTION_DISABLED');
        const updatePath = paths[0] + '/update/{mp_id}';
        if (!spec.paths[updatePath]?.get) throw new Error('WERSS_RESPONSE_CHANGED');
        const updateResponse = await network.get(new URL(paths[0] + '/update/' + encodeURIComponent(row.id), base).href, { trustedOrigin, headers });
        // 40402 means the subscription was refreshed recently; the cached feed remains usable.
        const updateBody = updateResponse.status === 200 ? JSON.parse(updateResponse.body) : {};
        if (updateResponse.status !== 200 || ![0, 40402].includes(updateBody.code)) throw new Error('WERSS_REFRESH_FAILED');
        // Route verified against upstream apis/rss.py; source override is optional.
        const raw = source.feedUrl ?? '/feed/' + encodeURIComponent(row.id) + '.xml';
        const url = webUrl(raw, base);
        if (url.origin !== trustedOrigin) throw new Error('CROSS_ORIGIN_SERVICE');
        url.searchParams.set('limit', String(Math.min(config.limits.maxArticles, 100)));
        result = await feed(url.href, label, trustedOrigin, cache);
      } else if (source.type === 'rss') result = await feed(source.url, label, undefined, cache);
      else if (source.type === 'sitemap') {
        const response = await network.page(source.url, 0, cache?.etag, cache?.lastModified);
        if (response.status === 304) result = { count: 0, errors: [], notModified: true,
          cache: { etag: cache?.etag, lastModified: cache?.lastModified, listHash: cache?.listHash } };
        else {
          const sitemap = parseSitemap(response.body);
          const pattern = source.urlPattern ? new RegExp(source.urlPattern, 'i') : RECRUIT_URL;
          const urls = [...sitemap.urls]; const errors = [];
          for (const child of sitemap.sitemaps.slice(0, source.maxSitemaps ?? 3)) {
            try {
              if (new URL(child).origin !== new URL(source.url).origin) throw new Error('CROSS_ORIGIN_SITEMAP');
              const childResponse = await network.page(child);
              if (childResponse.status !== 304) urls.push(...parseSitemap(childResponse.body).urls);
            } catch (error) { errors.push(errorCode(error)); }
          }
          const candidates = urls.filter(candidate => pattern.test(candidate));
          const after = source.cursor?.sitemapAfter;
          let start = after ? Math.max(0, candidates.indexOf(after) + 1) : 0;
          if (start >= candidates.length) start = 0;
          const batch = candidates.slice(start, start + config.limits.maxLinks);
          let count = 0;
          for (const url of batch) {
            if (seen.has(url)) continue;
            try { await webpage(url, label); count++; } catch (error) { errors.push(errorCode(error)); }
          }
          const nextCursor = batch.length && start + batch.length < candidates.length
            ? { sitemapAfter: batch[batch.length - 1] } : {};
          result = { count, errors, cursor: nextCursor, cache: { etag: response.headers?.etag ?? null,
            lastModified: response.headers?.['last-modified'] ?? null, listHash: hash(response.body) } };
        }
      } else if (source.type === 'api') {
        const pagination = source.pagination;
        const maxPages = pagination?.maxPages ?? 1;
        let page = source.cursor?.page ?? pagination?.startPage ?? 1;
        let cursorValue = source.cursor?.cursor;
        let nextCursor = null;
        let count = 0; const errors = []; let lastResponse = null;
        for (let index = 0; index < maxPages; index++) {
          const url = new URL(source.url);
          let requestBody = source.body == null ? undefined : { ...source.body };
          if (pagination?.mode === 'cursor') {
            if (cursorValue != null) {
              if (pagination.bodyCursorField) requestBody = { ...requestBody, [pagination.bodyCursorField]: cursorValue };
              else url.searchParams.set(pagination.cursorParam ?? 'cursor', String(cursorValue));
            }
          } else if (pagination) {
            if (pagination.bodyPageField) requestBody = { ...requestBody, [pagination.bodyPageField]: page };
            else url.searchParams.set(pagination.pageParam ?? 'page', String(page));
          }
          const response = String(source.method ?? 'GET').toUpperCase() === 'POST'
            ? await network.get(url.href, { method: 'POST', body: requestBody, headers: source.headers ?? {} })
            : await network.page(url.href, 0,
              pagination ? undefined : cache?.etag, pagination ? undefined : cache?.lastModified);
          if (response.status === 304) {
            result = { count: 0, errors: [], notModified: true,
              cache: { etag: cache?.etag, lastModified: cache?.lastModified, listHash: cache?.listHash } };
            break;
          }
          lastResponse = response;
          let payload;
          try { payload = JSON.parse(response.body); } catch { throw new Error('INVALID_API_RESPONSE'); }
          const items = parseApi(payload, source);
          for (const item of items.slice(0, config.limits.maxLinks)) {
            if (seen.has(item.url)) continue;
            try {
              item.url = canonical(item.url, source.url);
              if (seen.has(item.url)) continue;
              if (item.hasContent) await persist(item, label);
              else await webpage(item.url, label);
              count++;
            } catch (error) { errors.push(errorCode(error)); }
          }
          if (!pagination) break;
          if (pagination.mode === 'cursor') {
            const next = pathValue(payload, pagination.nextPath ?? 'next');
            if (next == null || next === '') { nextCursor = {}; break; }
            cursorValue = next; nextCursor = { cursor: next };
          } else {
            if (items.length === 0) { nextCursor = {}; break; }
            page += 1; nextCursor = { page };
          }
        }
        if (!result) result = { count, errors, cursor: nextCursor,
          cache: pagination || !lastResponse ? undefined : { etag: lastResponse.headers?.etag ?? null,
            lastModified: lastResponse.headers?.['last-modified'] ?? null, listHash: hash(lastResponse.body) } };
      } else if (source.type === 'inbox') {
        const inbox = await readInbox(source.dir, source.cursor, config.limits.maxLinks);
        let count = 0; const errors = [...inbox.errors];
        for (const item of inbox.items) {
          try {
            const article = { url: item.url, title: String(item.title ?? item.url),
              text: String(item.text ?? item.content ?? '').slice(0, 2_000_000),
              publishedAt: item.publishedAt ?? item.date ?? null };
            const url = canonical(article.url);
            if (seen.has(url)) continue;
            if (article.text.length >= 80) await persist(article, label);
            else await webpage(url, label);
            count++;
          } catch (error) { errors.push(errorCode(error)); }
        }
        result = { count, errors, cursor: inbox.cursor, truncated: inbox.truncated };
      } else if (source.type === 'campus') {
        const since = new Date(+now - (config.freshnessDays ?? 30) * 86400000);
        const knownUrls = persistent
          ? async urls => {
            const found = new Set();
            for (let offset = 0; offset < urls.length; offset += 500) {
              const chunk = urls.slice(offset, offset + 500);
              const existing = await db.query(`SELECT a.url FROM collection_articles a
                JOIN collection_evidence e ON e.article_id = a.id
                WHERE e.source = $1 AND a.url = ANY($2::text[])`, [label, chunk]);
              for (const row of existing.rows) found.add(row.url);
            }
            return found;
          }
          : null;
        const campus = await collectCampusSource(source, {
          network,
          now,
          since,
          limits: config.limits,
          maxItems: Math.max(0, config.limits.maxArticles - saved),
          knownUrls,
        });
        const errors = [...campus.errors];
        let count = 0;
        for (const article of campus.items) {
          try {
            const articleUrl = canonical(article.url);
            if (seen.has(articleUrl)) continue;
            if (saved >= config.limits.maxArticles) {
              errors.push('ARTICLE_BUDGET');
              break;
            }
            await persist(article, label);
            count++;
          } catch (error) {
            errors.push(errorCode(error));
          }
        }
        result = {
          count,
          errors: [...new Set(errors)],
          truncated: campus.truncated || errors.includes('ARTICLE_BUDGET'),
          feeds: campus.feeds,
          skippedExisting: campus.skippedExisting ?? 0,
          skippedFiltered: campus.skippedFiltered ?? 0,
        };
      } else {
        const article = await fetchPage(source.url, cache);
        if (article.notModified) result = { count: 0, errors: [], notModified: true,
          cache: { etag: cache?.etag, lastModified: cache?.lastModified, listHash: cache?.listHash } };
        else if (cache?.listHash && cache.listHash === article.cache.listHash) {
          result = { count: 0, errors: [], notModified: true, cache: article.cache };
        } else {
          let count = 0; const errors = [];
          if (!source.listPage) { await persist(article, label); count = 1; }
          const pattern = source.urlPattern ? new RegExp(source.urlPattern, 'i') : null;
          for (const url of article.links.slice(0, config.limits.maxLinks)) {
            if (pattern && !pattern.test(url)) continue;
            if (seen.has(url)) continue;
            try { await webpage(url, label); count++; } catch (error) { errors.push(errorCode(error)); }
          }
          result = { count, errors, cache: article.cache };
        }
      }
      row = { source: label, status: result.errors.length || result.truncated ? 'partial' : 'ok', ...result };
    } catch (error) {
      const code = errorCode(error);
      row = { source: label, status: /NOT_CONFIGURED|SUBSCRIPTION|FEED_URL_REQUIRED|INBOX_NOT_FOUND/.test(code) ? 'blocked' : 'failed', count: 0, error: code };
    }
    const counts = freshnessStats.get(label) ?? {};
    row.fresh = counts.fresh ?? 0; row.stale = counts.stale ?? 0; row.unknown = counts.unknown ?? 0;
    if (persistent) await finishSourceResult(db, label, runId, row, defaultInterval(source));
    reports.push(row);
  }
  if (options.discovery !== false && config.search.enabled) {
    const searchDue = !dueIds || dueIds.has('search:discovery');
    if (searchDue) {
      const runId = persistent ? await startSourceRun(db, 'search:discovery') : null;
      const summary = { status: 'ok', count: 0, discovered: 0, errors: [] };
      if (!env.BRAVE_SEARCH_API_KEY) {
        summary.status = 'blocked'; summary.error = 'SEARCH_NOT_CONFIGURED';
        reports.push({ source: 'search', status: 'blocked', count: 0, error: 'SEARCH_NOT_CONFIGURED' });
      } else {
        for (const template of config.search.queries) {
          const query = template.replaceAll('{year}', String(year)).replaceAll('{cohort}', String(year + 1));
          try {
            const stats = await search(query, 'search:' + query);
            summary.count += stats.count; summary.discovered += stats.discovered;
            summary.errors.push(...stats.errors);
            reports.push({ source: 'search:' + query, status: stats.errors.length ? 'partial' : 'ok',
              count: stats.count, discovered: stats.discovered, errors: stats.errors });
          } catch (error) {
            summary.errors.push(errorCode(error));
            reports.push({ source: 'search:' + query, status: 'failed', count: 0, discovered: 0, errors: [], error: errorCode(error) });
          }
        }
        summary.status = summary.errors.length ? 'partial' : 'ok';
      }
      if (persistent) await finishSourceResult(db, 'search:discovery', runId, summary, config.search.intervalMinutes ?? 1440);
    }
  }
  return reports;
}
