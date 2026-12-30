import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pool } from '../db.js';
import { createNetwork } from './network.js';
import { collect } from './collect.js';
import { migrate, withRun, promoteCandidate, rejectCandidate } from './store.js';
import { FRESHNESS, normalizeTarget } from './target.js';
import { CAMPUS_SITE_IDS } from './campus/index.js';

export async function loadConfig(path = process.env.COLLECTION_CONFIG ?? 'config/collection.json') {
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (config.version !== 1 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(config.schedule)) throw new Error('INVALID_CONFIG');
  for (const [key, min, max] of [['maxArticles',1,1000],['maxLinks',0,100],['maxBytes',1024,10485760],['timeoutMs',100,60000],['requestDelayMs',0,60000]]) {
    if (!Number.isInteger(config.limits?.[key]) || config.limits[key] < min || config.limits[key] > max) throw new Error('INVALID_LIMIT_' + key);
  }
  if (config.freshnessDays != null && (!Number.isInteger(config.freshnessDays) || config.freshnessDays < 1 || config.freshnessDays > 365)) throw new Error('INVALID_FRESHNESS_DAYS');
  if (!Array.isArray(config.sources) || config.sources.some(s => !['wechat','web','rss','sitemap','api','inbox','campus'].includes(s.type)
      || (s.type === 'wechat' ? !s.name : s.type === 'inbox' ? !s.name || !s.dir : !s.url)
      || (s.type === 'campus' && (typeof s.site !== 'string' || !CAMPUS_SITE_IDS.includes(s.site))))) throw new Error('INVALID_SOURCES');
  if (config.sources.some(s => s.enabled != null && typeof s.enabled !== 'boolean')) throw new Error('INVALID_SOURCE_ENABLED');
  if (config.sources.some(s => s.listPage != null && typeof s.listPage !== 'boolean')) throw new Error('INVALID_SOURCE_LISTPAGE');
  if (config.sources.some(s => s.type === 'campus' && (
    (s.maxPages != null && (!Number.isInteger(s.maxPages) || s.maxPages < 1 || s.maxPages > 500))
    || (s.feeds != null && (!Array.isArray(s.feeds) || s.feeds.length === 0 || s.feeds.length > 32
      || s.feeds.some(key => typeof key !== 'string' || key.length > 64 || !/^[a-z0-9-]+$/.test(key))))))) {
    throw new Error('INVALID_SOURCE_CAMPUS');
  }
  if (config.sources.some(s => {
    if (s.type !== 'api') return false;
    if (s.method != null && !['GET', 'POST'].includes(String(s.method).toUpperCase())) return true;
    if (s.body != null && (typeof s.body !== 'object' || Array.isArray(s.body))) return true;
    if (s.headers != null && (typeof s.headers !== 'object' || Array.isArray(s.headers))) return true;
    for (const key of ['urlTemplate', 'titleTemplate']) {
      if (s[key] != null && (typeof s[key] !== 'string' || s[key].length > 500)) return true;
    }
    return false;
  })) throw new Error('INVALID_SOURCE_API');
  if (config.sources.some(s => s.type === 'inbox' && (typeof s.dir !== 'string' || s.dir.length > 1000))) throw new Error('INVALID_SOURCE_INBOX');
  if (config.sources.some(s => {
    if (s.urlPattern == null) return false;
    if (typeof s.urlPattern !== 'string' || s.urlPattern.length > 500) return true;
    try { new RegExp(s.urlPattern); return false; } catch { return true; }
  })) throw new Error('INVALID_SOURCE_PATTERN');
  if (config.sources.some(s => s.maxSitemaps != null && (!Number.isInteger(s.maxSitemaps) || s.maxSitemaps < 1 || s.maxSitemaps > 20))) throw new Error('INVALID_SOURCE_SITEMAPS');
  if (config.sources.some(s => {
    const p = s.pagination;
    if (p == null) return false;
    if (typeof p !== 'object' || !['page', 'cursor'].includes(p.mode)) return true;
    if (!Number.isInteger(p.maxPages) || p.maxPages < 1 || p.maxPages > 20) return true;
    if (p.startPage != null && (!Number.isInteger(p.startPage) || p.startPage < 1)) return true;
    for (const key of ['pageParam', 'cursorParam', 'nextPath', 'bodyPageField', 'bodyCursorField']) {
      if (p[key] != null && (typeof p[key] !== 'string' || p[key].length > 100)) return true;
    }
    return false;
  })) throw new Error('INVALID_SOURCE_PAGINATION');
  if (config.sources.some(s => s.intervalMinutes != null
    && (!Number.isInteger(s.intervalMinutes) || s.intervalMinutes < 1 || s.intervalMinutes > 10080))) throw new Error('INVALID_SOURCE_INTERVAL');
  if (!config.search || typeof config.search.enabled !== 'boolean' || !Array.isArray(config.search.queries)
      || config.search.queries.length > 50 || config.search.queries.some(q => typeof q !== 'string' || q.length > 500)
      || !Number.isInteger(config.search.pages) || config.search.pages < 1 || config.search.pages > 10
      || !Number.isInteger(config.search.count) || config.search.count < 1 || config.search.count > 20) throw new Error('INVALID_SEARCH');
  if (config.search.freshness != null && !FRESHNESS.has(config.search.freshness)) throw new Error('INVALID_SEARCH_FRESHNESS');
  if (config.search.intervalMinutes != null
    && (!Number.isInteger(config.search.intervalMinutes) || config.search.intervalMinutes < 1 || config.search.intervalMinutes > 10080)) throw new Error('INVALID_SEARCH_INTERVAL');
  if (config.targets != null && (!Array.isArray(config.targets) || config.targets.length > 20)) throw new Error('INVALID_TARGETS');
  config.targets = (config.targets ?? []).map(normalizeTarget);
  return config;
}
async function once(config, options = {}) {
  return withRun(pool, db => collect(config, db, createNetwork(config.limits), process.env, new Date(), options));
}
function option(name) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
function options(name) {
  return process.argv.flatMap((arg, index) => arg === '--' + name && process.argv[index + 1] ? [process.argv[index + 1]] : []);
}
async function searchTarget() {
  const days = option('days');
  const target = normalizeTarget({
    region: option('region') ?? '', industry: option('industry') ?? '',
    keywords: (option('keywords') ?? '').split(','),
    queries: options('query'),
    freshness: option('freshness') ?? undefined,
    freshnessDays: days == null ? undefined : Number(days),
    minRelevance: option('min') == null ? undefined : Number(option('min')),
  });
  const config = await loadConfig();
  config.sources = []; config.search = { ...config.search, enabled: false }; config.targets = [target];
  const result = await once(config);
  console.log(JSON.stringify({ status: result.status, target, report: result.report }, null, 2));
  const targetReport = result.report.find(row => row.source === 'target:' + target.id);
  if (result.status !== 'skipped' && targetReport?.status !== 'blocked') {
    const rows = await pool.query(`SELECT a.url,a.title,a.published_at,t.relevance,t.first_seen_at,t.last_seen_at,
        (a.duplicate_of IS NOT NULL) AS duplicate
      FROM collection_target_articles t JOIN collection_articles a ON a.id=t.article_id
      WHERE t.target_id=$1
      ORDER BY t.relevance DESC, COALESCE(a.published_at,a.discovered_at) DESC LIMIT 20`, [target.id]);
    console.log(JSON.stringify(rows.rows, null, 2));
  }
  process.exitCode = ['ok', 'skipped'].includes(result.status) ? 0 : 2;
}
async function listTargets() {
  await migrate(pool);
  const rows = await pool.query(`SELECT t.id,t.region,t.industry,t.freshness_days,t.last_run_at,
      count(x.article_id) AS hits,
      count(x.article_id) FILTER (WHERE a.duplicate_of IS NULL) AS unique_hits,
      count(x.article_id) FILTER (WHERE a.duplicate_of IS NULL
        AND a.published_at >= now() - make_interval(days => t.freshness_days)) AS fresh_hits
    FROM collection_targets t
    LEFT JOIN collection_target_articles x ON x.target_id=t.id
    LEFT JOIN collection_articles a ON a.id=x.article_id
    GROUP BY t.id,t.region,t.industry,t.freshness_days,t.last_run_at
    ORDER BY t.last_run_at DESC NULLS LAST`);
  console.log(JSON.stringify(rows.rows, null, 2));
}
async function listSources() {
  await migrate(pool);
  const rows = await pool.query(`SELECT id,kind,name,enabled,managed_by,interval_minutes,
      next_run_at,last_checked_at,last_success_at,last_status,last_error,fail_count
    FROM collection_sources ORDER BY kind,name`);
  console.log(JSON.stringify(rows.rows, null, 2));
}
async function listArticles() {
  await migrate(pool);
  const limitOption = option('limit');
  const limit = limitOption == null ? 50 : Number(limitOption);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('INVALID_ARTICLE_LIMIT');
  const daysOption = option('days');
  let days = null;
  if (daysOption != null) {
    days = Number(daysOption);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('INVALID_ARTICLE_DAYS');
  }
  const source = option('source');
  const includeContent = process.argv.includes('--content');
  const params = [];
  const conditions = [];
  if (source) {
    const index = params.push(source);
    conditions.push(`EXISTS (SELECT 1 FROM collection_evidence e WHERE e.article_id=a.id AND e.source=$${index})`);
  }
  if (days != null) {
    const index = params.push(days);
    conditions.push(`a.published_at >= now() - ($${index} * interval '1 day')`);
  }
  const limitIndex = params.push(limit);
  const fields = `a.id,a.url,a.title,a.classification,a.published_at,a.freshness,a.duplicate_of,
      a.discovered_at,a.checked_at${includeContent ? ',a.body AS content' : ''},
      (SELECT string_agg(e.source, ', ' ORDER BY e.source) FROM collection_evidence e WHERE e.article_id=a.id) AS sources`;
  const result = await pool.query(`SELECT ${fields} FROM collection_articles a
    ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
    ORDER BY COALESCE(a.published_at,a.discovered_at) DESC, a.id LIMIT $${limitIndex}`, params);
  console.log(JSON.stringify(result.rows, null, 2));
}
async function candidates() {
  await migrate(pool);
  const approve = option('approve');
  const reject = option('reject');
  const url = approve ?? reject;
  if (url) {
    console.log(JSON.stringify(approve ? await promoteCandidate(pool, url) : await rejectCandidate(pool, url), null, 2));
    return;
  }
  const rows = await pool.query(`SELECT domain,url,query,status,source_id,discovered_at,reviewed_at,note
    FROM collection_candidates ORDER BY discovered_at DESC LIMIT 100`);
  console.log(JSON.stringify(rows.rows, null, 2));
}
async function main() {
  const command = process.argv[2] ?? 'run';
  if (command === 'report') {
    await migrate(pool);
    const result = await pool.query('SELECT * FROM collection_runs ORDER BY started_at DESC LIMIT 5');
    console.log(JSON.stringify(result.rows, null, 2)); return;
  }
  if (command === 'articles') { await listArticles(); return; }
  if (command === 'sources') { await listSources(); return; }
  if (command === 'candidates') { await candidates(); return; }
  if (command === 'search') { await searchTarget(); return; }
  if (command === 'targets') { await listTargets(); return; }
  if (command === 'campus') {
    const config = await loadConfig();
    if (!config.sources.some(source => source.type === 'campus' && source.enabled !== false)) throw new Error('NO_CAMPUS_SOURCES');
    const result = await once(config, {
      onlyTypes: ['campus'],
      discovery: false,
      targets: false,
      onlyDue: process.argv.includes('--due'),
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = ['ok', 'skipped'].includes(result.status) ? 0 : 2;
    return;
  }
  if (command === 'wechat') {
    throw new Error('WECHAT_FROZEN');
  }
  if (!['run','worker'].includes(command)) throw new Error('INVALID_COMMAND');
  const config = await loadConfig();
  if (command === 'run') {
    const result = await once(config, { onlyDue: process.argv.includes('--due') });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = ['ok','skipped'].includes(result.status) ? 0 : 2; return;
  }
  await migrate(pool);
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; }); process.once('SIGTERM', () => { stopping = true; });
  console.log('采集调度已启动，按来源间隔检查');
  try { console.log(JSON.stringify(await once(config, { targets: false }))); }
  catch { console.error('COLLECTION_RUN_FAILED'); }
  while (!stopping) {
    const due = await pool.query(`SELECT count(*)::int AS count FROM collection_sources
      WHERE enabled AND next_run_at <= now()`);
    if (due.rows[0].count > 0) {
      try { console.log(JSON.stringify(await once(config, { onlyDue: true, targets: false }))); }
      catch { console.error('COLLECTION_RUN_FAILED'); }
    }
    await new Promise(resolve => setTimeout(resolve, 30000));
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    const known = /^(INVALID|TARGET_REQUIRED|CANDIDATE|NO_CAMPUS_SOURCES|NO_WECHAT_SOURCES|WECHAT_FROZEN|UNKNOWN_CAMPUS_FEED)/.test(error.message ?? '');
    console.error(known ? error.message : 'COLLECTION_START_FAILED：检查配置与数据库连接。');
    process.exitCode = 1;
  }).finally(() => pool.end());
}
