import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonical, classify, contentFingerprint, hash, headSimilarity, parseDate, sameTitle } from './parse.js';

export async function migrate(db) {
  await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
}
export async function rootOf(db, id) {
  const result = await db.query(`WITH RECURSIVE chain AS (
      SELECT id, duplicate_of FROM collection_articles WHERE id=$1
      UNION ALL
      SELECT a.id, a.duplicate_of FROM collection_articles a JOIN chain c ON a.id=c.duplicate_of
    ) SELECT id FROM chain WHERE duplicate_of IS NULL LIMIT 1`, [id]);
  return result.rows[0]?.id ?? id;
}
async function findDuplicate(db, id, dedupHash, article) {
  const exact = await db.query(`SELECT id FROM collection_articles
    WHERE dedup_hash=$1 AND id<>$2 ORDER BY discovered_at,id LIMIT 1`, [dedupHash, id]);
  if (exact.rowCount) return exact.rows[0].id;
  // Near-duplicates are only compared with the recent window; full table scans are not acceptable.
  const recent = await db.query(`SELECT id,title,left(body,1200) AS head FROM collection_articles
    WHERE id<>$1 AND discovered_at > now() - interval '45 days'
    ORDER BY discovered_at DESC LIMIT 300`, [id]);
  for (const row of recent.rows) {
    if (sameTitle(article.title, row.title) && headSimilarity(article.text, row.head) >= 0.55) return row.id;
  }
  return null;
}
export async function saveArticle(db, article, source) {
  const url = canonical(article.url); const id = hash(url);
  const text = String(article.text ?? '');
  const dedupHash = contentFingerprint(article.title, text);
  const publishedAt = parseDate(article.publishedAt);
  const freshness = article.freshness ?? 'unknown';
  let duplicateOf = await findDuplicate(db, id, dedupHash, { title: article.title, text });
  if (duplicateOf) {
    duplicateOf = await rootOf(db, duplicateOf);
    if (duplicateOf === id) duplicateOf = null;
  }
  await db.query('BEGIN');
  try {
    const saved = await db.query(`INSERT INTO collection_articles
      (id,url,title,body,content_hash,dedup_hash,published_at,freshness,classification,duplicate_of)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO UPDATE SET
      title=excluded.title,body=excluded.body,content_hash=excluded.content_hash,
      dedup_hash=excluded.dedup_hash,
      published_at=COALESCE(excluded.published_at, collection_articles.published_at),
      freshness=excluded.freshness,
      classification=excluded.classification,
      duplicate_of=COALESCE(collection_articles.duplicate_of, excluded.duplicate_of),
      checked_at=now() RETURNING id, duplicate_of`,
    [id, url, article.title, text, hash(text), dedupHash, publishedAt, freshness,
      classify(article.title + ' ' + text), duplicateOf]);
    await db.query(`INSERT INTO collection_evidence(article_id,source) VALUES($1,$2)
      ON CONFLICT(article_id,source) DO UPDATE SET checked_at=now()`, [id, source]);
    await db.query('COMMIT');
    return { id, duplicateOf: saved.rows[0].duplicate_of };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
}
export async function ensureTarget(db, target) {
  await db.query(`INSERT INTO collection_targets(id,region,industry,keywords,freshness_days,last_run_at)
    VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT(id) DO UPDATE SET
    region=excluded.region,industry=excluded.industry,keywords=excluded.keywords,
    freshness_days=excluded.freshness_days,last_run_at=now()`,
  [target.id, target.region, target.industry, JSON.stringify(target.keywords), target.freshnessDays]);
}
export async function saveTargetHit(db, target, article, query, relevance) {
  await db.query(`INSERT INTO collection_target_articles(target_id,article_id,query,relevance)
    VALUES($1,$2,$3,$4) ON CONFLICT(target_id,article_id) DO UPDATE SET
    query=excluded.query,relevance=excluded.relevance,last_seen_at=now()`,
  [target.id, article.saved.id, query, relevance]);
}
export function sourceLabel(source) {
  if (source.type === 'wechat') return 'wechat:' + source.name;
  if (source.type === 'inbox') return 'inbox:' + (source.name ?? source.dir);
  if (source.type === 'campus') return 'campus:' + source.site;
  return source.type + ':' + source.url;
}
export async function activeSources(db) {
  const result = await db.query(`SELECT id,kind,name,url,interval_minutes,config,cursor
    FROM collection_sources WHERE enabled AND kind IN ('rss','web','wechat','sitemap','api','inbox','campus')
    ORDER BY created_at,id`);
  return result.rows.map(row => {
    const config = typeof row.config === 'string' ? JSON.parse(row.config) : row.config ?? {};
    return { ...config, type: row.kind,
      name: row.kind === 'wechat' || row.kind === 'inbox' ? row.name : undefined,
      url: row.url || config.url,
      cursor: row.cursor ?? {},
      intervalMinutes: row.interval_minutes };
  });
}
export const defaultInterval = source => source.intervalMinutes
  ?? (source.type === 'wechat' ? 360 : source.type === 'inbox' ? 5 : 1440);
export async function syncConfigSources(db, sources) {
  const ids = [];
  for (const source of sources) {
    const id = sourceLabel(source);
    ids.push(id);
    await db.query(`INSERT INTO collection_sources(id,kind,name,url,interval_minutes,config,enabled,next_run_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT(id) DO UPDATE SET
      kind=excluded.kind,name=excluded.name,url=excluded.url,
      interval_minutes=excluded.interval_minutes,config=excluded.config,
      enabled=excluded.enabled,updated_at=now()`,
    [id, source.type, source.name ?? source.url, source.url ?? '', defaultInterval(source), JSON.stringify(source),
      source.enabled !== false]);
  }
  // Config-managed sources removed from the file are disabled, not deleted; manual sources are untouched.
  await db.query(`UPDATE collection_sources SET enabled=false,updated_at=now()
    WHERE managed_by='config' AND enabled AND NOT (id = ANY($1::text[]))`, [ids]);
  return ids;
}
export async function syncDiscoverySource(db, search) {
  const id = 'search:discovery';
  if (!search.enabled) {
    await db.query(`UPDATE collection_sources SET enabled=false,updated_at=now() WHERE id=$1`, [id]);
    return id;
  }
  await db.query(`INSERT INTO collection_sources(id,kind,name,url,interval_minutes,config,managed_by,next_run_at)
    VALUES($1,'search','discovery','',$2,$3,'search',now()) ON CONFLICT(id) DO UPDATE SET
    interval_minutes=excluded.interval_minutes,config=excluded.config,managed_by='search',enabled=true,updated_at=now()`,
  [id, search.intervalMinutes ?? 1440, JSON.stringify({ queries: search.queries, freshness: search.freshness })]);
  return id;
}
export async function promoteCandidate(db, url) {
  let origin;
  try { origin = new URL(url).origin + '/'; } catch { throw new Error('INVALID_CANDIDATE_URL'); }
  const candidate = (await db.query('SELECT url FROM collection_candidates WHERE url=$1 LIMIT 1', [url])).rows[0];
  if (!candidate) throw new Error('CANDIDATE_NOT_FOUND');
  await db.query(`INSERT INTO collection_sources(id,kind,name,url,interval_minutes,config,managed_by,next_run_at)
    VALUES($1,'web',$2,$3,1440,$4,'manual',now()) ON CONFLICT(id) DO UPDATE SET
    enabled=true,managed_by='manual',updated_at=now()`,
  ['web:' + origin, new URL(origin).hostname, origin, JSON.stringify({ type: 'web', url: origin })]);
  await db.query(`UPDATE collection_candidates SET status='active',reviewed_at=now() WHERE url=$1`, [url]);
  return { status: 'active', url, source: 'web:' + origin };
}
export async function rejectCandidate(db, url) {
  await db.query(`UPDATE collection_candidates SET status='rejected',reviewed_at=now() WHERE url=$1`, [url]);
  return { status: 'rejected', url };
}
export async function startSourceRun(db, sourceId) {
  const id = randomUUID();
  await db.query(`INSERT INTO collection_source_runs(id,source_id,status) VALUES($1,$2,'running')`, [id, sourceId]);
  return id;
}
export async function finishSourceResult(db, sourceId, runId, result, intervalMinutes) {
  const success = result.status === 'ok' || result.status === 'partial';
  const current = await db.query('SELECT fail_count FROM collection_sources WHERE id=$1', [sourceId]);
  const failCount = success ? 0 : (current.rows[0]?.fail_count ?? 0) + 1;
  const backoff = success ? intervalMinutes : Math.min(intervalMinutes * 2 ** (failCount - 1), 10080);
  await db.query(`UPDATE collection_sources SET last_checked_at=now(),
      last_status=$2,last_error=$3,fail_count=$4,
      last_success_at=CASE WHEN $2 IN ('ok','partial') THEN now() ELSE last_success_at END,
      etag=COALESCE($6,etag),last_modified=COALESCE($7,last_modified),list_hash=COALESCE($8,list_hash),
      cursor=COALESCE($9,cursor),
      next_run_at=now() + make_interval(mins => $5),updated_at=now()
    WHERE id=$1`, [sourceId, result.status, result.error ?? null, failCount, backoff,
    result.cache?.etag ?? null, result.cache?.lastModified ?? null, result.cache?.listHash ?? null,
    result.cursor == null ? null : JSON.stringify(result.cursor)]);
  await db.query(`UPDATE collection_source_runs SET finished_at=now(),status=$3,count=$4,report=$5
    WHERE id=$1 AND source_id=$2`, [runId, sourceId, result.status, result.count ?? 0, JSON.stringify(result)]);
}

export async function withRun(pool, run) {
  const db = await pool.connect(); const id = randomUUID(); let locked = false;
  try {
    const lock = await db.query('SELECT pg_try_advisory_lock(78234199) AS locked');
    locked = lock.rows[0].locked;
    if (!locked) return { status: 'skipped', report: [{ error: 'ALREADY_RUNNING' }] };
    await migrate(db);
    await db.query(`UPDATE collection_runs SET status='interrupted',finished_at=now()
      WHERE status='running'`);
    await db.query(`INSERT INTO collection_runs(id,status) VALUES($1,'running')`, [id]);
    const report = await run(db);
    const status = report.every(row => row.status === 'ok') ? 'ok' : 'partial';
    await db.query('UPDATE collection_runs SET finished_at=now(),status=$2,report=$3 WHERE id=$1', [id, status, JSON.stringify(report)]);
    return { id, status, report };
  } catch (error) {
    if (locked) await db.query(`UPDATE collection_runs SET finished_at=now(),status='failed' WHERE id=$1`, [id]).catch(() => {});
    throw error;
  } finally {
    if (locked) await db.query('SELECT pg_advisory_unlock(78234199)').catch(() => {});
    db.release();
  }
}
