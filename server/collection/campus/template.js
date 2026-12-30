import { canonical, hash, pathValue } from '../parse.js';
import { errorCode } from '../errors.js';
import { beijingDay, htmlToText, keptInWindow, requestJson, selectFeeds } from './util.js';

const HOUR = 3600000;
const isPresent = value => value !== undefined && value !== null && value !== '';
const titleOf = value => htmlToText(value).replace(/\s+/g, ' ').trim();
const urlKey = url => hash(url).slice(0, 32);

function renderTemplate(value, resolve) {
  if (typeof value === 'string') {
    const whole = /^\{([^{}]+)\}$/.exec(value);
    if (whole) {
      const resolved = resolve(whole[1].trim());
      return resolved ?? '';
    }
    return value.replace(/\{([^{}]+)\}/g, (_match, key) => {
      const resolved = resolve(key.trim());
      return resolved == null ? '' : String(resolved);
    });
  }
  if (Array.isArray(value)) return value.map(item => renderTemplate(item, resolve));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderTemplate(item, resolve)]));
  }
  return value;
}

function resolverFor(row, feedParams, auth) {
  return key => {
    if (key.startsWith('auth.')) return auth?.[key.slice(5)];
    if (row) {
      const value = pathValue(row, key);
      if (isPresent(value)) return value;
    }
    if (feedParams) {
      const value = pathValue(feedParams, key);
      if (isPresent(value)) return value;
    }
    return undefined;
  };
}

function requestFor(template, request, resolve, additions = {}) {
  const url = new URL(renderTemplate(request.url, resolve), template.baseUrl);
  const query = { ...(renderTemplate(request.query ?? {}, resolve) ?? {}), ...(additions.query ?? {}) };
  for (const [key, value] of Object.entries(query)) {
    if (isPresent(value)) url.searchParams.set(key, String(value));
  }
  const headers = renderTemplate({ ...(template.headers ?? {}), ...(request.headers ?? {}) }, resolve);
  const baseBody = request.body == null ? {} : renderTemplate(request.body, resolve);
  const body = baseBody && typeof baseBody === 'object' && !Array.isArray(baseBody)
    ? { ...baseBody, ...(additions.body ?? {}) }
    : baseBody;
  const method = String(request.method ?? 'GET').toUpperCase();
  const options = { method, headers };
  if (request.bodyType === 'form') options.form = body ?? {};
  else if (request.bodyType === 'json') options.json = body ?? {};
  else if (isPresent(body)) options.body = body;
  return { url: url.href, options };
}

function expiryMs(value) {
  if (!isPresent(value)) return null;
  const number = Number(value);
  if (Number.isFinite(number) && /^\d+(?:\.\d+)?$/.test(String(value).trim())) {
    return number < 1e12 ? number * 1000 : number;
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function responseFailure(template, payload) {
  if (!template.response) return null;
  const successPath = template.response.successPath ?? 'code';
  const successValues = template.response.successValues ?? [0];
  const value = pathValue(payload, successPath);
  if (successValues.map(String).includes(String(value))) return null;
  const text = JSON.stringify(payload);
  const mapped = template.response.errors?.[String(value)];
  return { code: mapped ?? template.response.defaultError ?? 'CAMPUS_API_REJECTED', text };
}

function rangeValue(format, instant) {
  if (format === 'iso') return instant.toISOString();
  if (format === 'datetime') return new Date(+instant + 8 * HOUR).toISOString().slice(0, 19).replace('T', ' ');
  return beijingDay(instant);
}

function contentOf(value) {
  return htmlToText(value ?? '');
}

const validAccept = accept => accept == null || (
  accept && typeof accept === 'object'
  && typeof accept.field === 'string' && accept.field
  && Array.isArray(accept.values) && accept.values.length > 0
  && accept.values.every(value => ['string', 'number', 'boolean'].includes(typeof value))
);
const validIncremental = incremental => incremental == null || (
  incremental && typeof incremental === 'object'
  && typeof incremental.stopOnKnown === 'boolean'
  && (incremental.confirm == null
    || (Number.isInteger(incremental.confirm) && incremental.confirm >= 0 && incremental.confirm <= 20))
);

export function validateCampusTemplate(template) {
  if (!template || typeof template !== 'object') throw new Error('INVALID_CAMPUS_TEMPLATE');
  if (typeof template.id !== 'string' || !/^[a-z0-9-]+$/.test(template.id)) throw new Error('INVALID_CAMPUS_TEMPLATE');
  if (typeof template.baseUrl !== 'string') throw new Error('INVALID_CAMPUS_TEMPLATE');
  try {
    const parsed = new URL(template.baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('INVALID_CAMPUS_TEMPLATE');
  } catch {
    throw new Error('INVALID_CAMPUS_TEMPLATE');
  }
  if (!Array.isArray(template.feeds) || template.feeds.length === 0) throw new Error('INVALID_CAMPUS_TEMPLATE');
  if (!validAccept(template.accept)) throw new Error('INVALID_CAMPUS_TEMPLATE');
  if (!validIncremental(template.incremental)) throw new Error('INVALID_CAMPUS_TEMPLATE');
  const keys = new Set();
  for (const feed of template.feeds) {
    if (!feed || typeof feed.key !== 'string' || !feed.key || keys.has(feed.key)) throw new Error('INVALID_CAMPUS_TEMPLATE');
    keys.add(feed.key);
    for (const field of ['name', 'titleField', 'dateField', 'urlTemplate']) {
      if (typeof feed[field] !== 'string' || !feed[field]) throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (!feed.list || typeof feed.list.url !== 'string' || typeof feed.list.itemsPath !== 'string') {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    const page = feed.list.page;
    if (!page || typeof page.param !== 'string' || !['query', 'body'].includes(page.in)
      || !Number.isInteger(page.start) || page.start < 0
      || !Number.isInteger(page.size) || page.size < 1 || page.size > 500
      || !Number.isInteger(page.maxPages) || page.maxPages < 1 || page.maxPages > 500) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (feed.list.method != null && !['GET', 'POST'].includes(String(feed.list.method).toUpperCase())) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (feed.list.bodyType != null && !['form', 'json'].includes(feed.list.bodyType)) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (feed.list.dateRange && (
      typeof feed.list.dateRange.startParam !== 'string' || typeof feed.list.dateRange.endParam !== 'string'
      || !['query', 'body'].includes(feed.list.dateRange.in)
      || !['date', 'datetime', 'iso'].includes(feed.list.dateRange.format ?? 'date'))) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    const hasContent = typeof feed.contentPath === 'string';
    const detail = feed.detail;
    if (!hasContent && !detail) throw new Error('INVALID_CAMPUS_TEMPLATE');
    if (detail && (typeof detail.url !== 'string'
      || (!Array.isArray(detail.contentPaths) && typeof detail.contentPath !== 'string')
      || (Array.isArray(detail.contentPaths) && !detail.contentPaths.length))) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (detail?.method != null && !['GET', 'POST'].includes(String(detail.method).toUpperCase())) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (detail?.bodyType != null && !['form', 'json'].includes(detail.bodyType)) {
      throw new Error('INVALID_CAMPUS_TEMPLATE');
    }
    if (!validAccept(feed.accept)) throw new Error('INVALID_CAMPUS_TEMPLATE');
    if (!validIncremental(feed.incremental)) throw new Error('INVALID_CAMPUS_TEMPLATE');
  }
  return template;
}

export async function collectWithTemplate(template, source = {}, context = {}) {
  validateCampusTemplate(template);
  const { network, now, since } = context;
  const maxItems = Number.isFinite(context.maxItems) ? context.maxItems : Infinity;
  const existingUrls = context.existingUrls instanceof Set ? context.existingUrls : new Set(context.existingUrls ?? []);
  const knownLookup = typeof context.knownUrls === 'function'
    ? async urls => {
      if (!urls.length) return new Set();
      const found = await context.knownUrls(urls);
      return found instanceof Set ? found : new Set(found ?? []);
    }
    : async urls => new Set(urls.filter(url => existingUrls.has(url)));
  const feeds = selectFeeds(source, template.feeds);
  const items = [];
  const errors = [];
  const feedReports = [];
  const seenKeys = new Set();
  const auth = template.auth ? { token: undefined, expiresAt: null } : null;
  const authRetry = template.auth?.retryPattern ? new RegExp(template.auth.retryPattern, 'i') : null;
  const refreshBefore = (template.auth?.refreshBeforeSeconds ?? 30) * 1000;

  async function ensureAuth(force = false) {
    if (!template.auth) return;
    if (!force && auth.token && (!auth.expiresAt || Date.now() + refreshBefore < auth.expiresAt)) return;
    const request = {
      url: template.auth.url,
      method: template.auth.method ?? 'GET',
      query: template.auth.query,
      body: template.auth.body,
      bodyType: template.auth.bodyType,
      headers: template.auth.headers,
    };
    const built = requestFor(template, request, resolverFor(null, null, auth));
    const payload = await requestJson(network, built.url, built.options);
    const token = pathValue(payload, template.auth.tokenPath);
    if (!isPresent(token)) throw new Error('CAMPUS_AUTH_FAILED');
    auth.token = String(token);
    auth.expiresAt = expiryMs(template.auth.expiresPath ? pathValue(payload, template.auth.expiresPath) : null);
  }

  async function api(request, row = null, feedParams = null, additions = {}) {
    await ensureAuth();
    for (let attempt = 0; attempt < 2; attempt++) {
      const built = requestFor(template, request, resolverFor(row, feedParams, auth), additions);
      const payload = await requestJson(network, built.url, built.options);
      const problem = responseFailure(template, payload);
      if (!problem) return payload;
      if (attempt === 0 && template.auth && authRetry?.test(problem.text)) {
        await ensureAuth(true);
        continue;
      }
      throw new Error(problem.code);
    }
    throw new Error('CAMPUS_API_REJECTED');
  }

  function dateRangeParams(dateRange, target) {
    if (!dateRange) return;
    const format = dateRange.format ?? 'date';
    target[dateRange.startParam] = rangeValue(format, since);
    target[dateRange.endParam] = rangeValue(format, now);
  }

  for (const feed of feeds) {
    const accept = feed.accept ?? template.accept ?? null;
    const incremental = feed.incremental ?? template.incremental ?? null;
    const stopOnKnown = incremental?.stopOnKnown === true;
    const confirmCount = Number.isInteger(incremental?.confirm) ? incremental.confirm : 3;
    const knownStopThreshold = confirmCount + 1;
    const report = {
      key: feed.key, name: feed.name, status: 'ok', count: 0, skippedExisting: 0, skippedFiltered: 0,
      errors: [], pages: 0, total: 0, incrementalStopped: false,
    };
    feedReports.push(report);
    const list = feed.list;
    const feedParams = feed.params ?? {};
    const page = list.page;
    const pageLimit = Number.isInteger(source.maxPages) ? Math.min(source.maxPages, page.maxPages) : page.maxPages;
    const feedSeenKeys = new Set();
    let totalPages = null;
    let totalKnown = false;
    let knownStreak = 0;
    let incrementalStopped = false;
    try {
      for (let index = 0; index < pageLimit; index++) {
        const currentPage = page.start + index;
        const additions = { query: {}, body: {} };
        const target = page.in === 'query' ? additions.query : additions.body;
        target[page.param] = currentPage;
        if (page.sizeParam) target[page.sizeParam] = page.size;
        if (list.dateRange) dateRangeParams(list.dateRange, list.dateRange.in === 'query' ? additions.query : additions.body);
        const payload = await api(list, null, feedParams, additions);
        const rows = pathValue(payload, list.itemsPath);
        if (!Array.isArray(rows)) throw new Error('INVALID_CAMPUS_RESPONSE');
        report.pages++;
        if (!totalKnown && list.totalPath) {
          const total = Number(pathValue(payload, list.totalPath));
          if (Number.isFinite(total) && total >= 0) {
            report.listed = total;
            totalPages = Math.ceil(total / page.size);
            totalKnown = true;
          }
        }
        if (!rows.length) break;
        let acceptedRows = 0;
        let newRows = 0;
        const candidates = [];
        for (const row of rows) {
          if (accept) {
            const value = pathValue(row, accept.field);
            if (!accept.values.map(String).includes(String(value))) {
              report.skippedFiltered++;
              continue;
            }
          }
          acceptedRows++;
          const resolve = resolverFor(row, feedParams, auth);
          let articleUrl;
          try {
            articleUrl = canonical(new URL(renderTemplate(feed.urlTemplate, resolve), template.baseUrl).href);
          } catch (error) {
            report.errors.push(errorCode(error));
            continue;
          }
          const key = urlKey(articleUrl);
          if (feedSeenKeys.has(key)) continue;
          feedSeenKeys.add(key);
          newRows++;
          const publishedAt = keptInWindow(pathValue(row, feed.dateField), since, now);
          if (!publishedAt) continue;
          if (seenKeys.has(key)) continue;
          candidates.push({ row, articleUrl, key, publishedAt });
        }
        if (candidates.length) {
          const known = await knownLookup(candidates.map(candidate => candidate.articleUrl));
          for (const candidate of candidates) {
            if (seenKeys.has(candidate.key)) continue;
            if (known.has(candidate.articleUrl)) {
              knownStreak++;
              report.skippedExisting++;
              seenKeys.add(candidate.key);
              if (stopOnKnown && knownStreak >= knownStopThreshold) {
                incrementalStopped = true;
                break;
              }
              continue;
            }
            knownStreak = 0;
            if (items.length >= maxItems) {
              report.errors.push('ARTICLE_BUDGET');
              break;
            }
            try {
              let text = contentOf(feed.contentPath ? pathValue(candidate.row, feed.contentPath) : '');
              let title = titleOf(pathValue(candidate.row, feed.titleField) ?? '');
              if (text.length < 80 && feed.detail) {
                const detailPayload = await api(feed.detail, candidate.row, feedParams);
                const paths = feed.detail.contentPaths ?? [feed.detail.contentPath];
                text = '';
                for (const path of paths) {
                  const contentCandidate = contentOf(pathValue(detailPayload, path));
                  if (contentCandidate.length >= 80) {
                    text = contentCandidate;
                    break;
                  }
                  if (!text && contentCandidate) text = contentCandidate;
                }
                if (!title && feed.detail.titlePath) {
                  title = titleOf(pathValue(detailPayload, feed.detail.titlePath) ?? '');
                }
              }
              if (!title) throw new Error('CAMPUS_TITLE_MISSING');
              if (text.length < 80) throw new Error('CONTENT_UNAVAILABLE');
              seenKeys.add(candidate.key);
              items.push({ url: candidate.articleUrl, title, text, publishedAt: candidate.publishedAt, feed: feed.key });
              report.count++;
            } catch (error) {
              report.errors.push(errorCode(error));
            }
          }
        }
        if (report.errors.includes('ARTICLE_BUDGET')) break;
        if (incrementalStopped) break;
        if (!newRows && acceptedRows > 0) break;
        if (rows.length < page.size) break;
        if (totalPages != null && index + 1 >= totalPages) break;
      }
      if (!incrementalStopped && !report.errors.includes('ARTICLE_BUDGET') && totalPages != null && report.pages < totalPages) {
        report.errors.push('PAGE_LIMIT_REACHED');
      }
      if (report.errors.length) report.status = report.count > 0 || report.skippedExisting > 0 ? 'partial' : 'failed';
    } catch (error) {
      report.errors.push(errorCode(error));
      report.status = report.count > 0 || report.skippedExisting > 0 ? 'partial' : 'failed';
    }
    report.incrementalStopped = incrementalStopped;
    report.total = report.count;
    errors.push(...report.errors);
  }

  return {
    items,
    errors: [...new Set(errors)],
    feeds: feedReports,
    truncated: errors.some(code => code === 'ARTICLE_BUDGET' || code === 'PAGE_LIMIT_REACHED'),
    skippedExisting: feedReports.reduce((total, report) => total + report.skippedExisting, 0),
    skippedFiltered: feedReports.reduce((total, report) => total + report.skippedFiltered, 0),
  };
}
