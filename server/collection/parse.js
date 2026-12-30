import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { webUrl } from './network.js';

export const hash = text => createHash('sha256').update(text).digest('hex');
const SOURCE_SUFFIX = /(?:[-–—_|｜:：]\s*)?(?:微信公众号|微信公众平台|就业信息网|就业网|学生就业指导中心|招生就业处|人才网|招聘网|人力资源和社会保障局|人民政府|官网)\s*$/;
export const normalizeText = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/g, '')
  .replace(/[，。！？；：、“”‘’（）【】《》〈〉…—·!?,.;:'"()[\]{}<>/\\|｜]/g, '');
export const normalizeTitle = title => normalizeText(title).replace(SOURCE_SUFFIX, '');
export function contentFingerprint(title, text) {
  return hash(normalizeText(title) + '|' + normalizeText(text));
}
const bigrams = text => {
  const output = new Set();
  for (let index = 0; index < text.length - 1; index++) output.add(text.slice(index, index + 2));
  return output;
};
const shingles = (text, size) => {
  const output = new Set();
  for (let index = 0; index <= text.length - size; index++) output.add(text.slice(index, index + size));
  return output;
};
function overlap(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0; for (const item of left) if (right.has(item)) shared++;
  return shared / (left.size + right.size - shared);
}
const years = text => new Set(text.match(/(?:19|20)\d{2}/g) ?? []);
export function sameTitle(left, right) {
  const a = normalizeTitle(left); const b = normalizeTitle(right);
  if (!a || !b) return false;
  if (a === b) return Math.min(a.length, b.length) >= 8;
  if (Math.min(a.length, b.length) < 12) return false;
  const leftYears = years(a); const rightYears = years(b);
  if (leftYears.size && rightYears.size && ![...leftYears].some(year => rightYears.has(year))) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  return overlap(bigrams(a), bigrams(b)) >= 0.9;
}
export const headSimilarity = (left, right) => overlap(shingles(String(left ?? '').slice(0, 1200), 5),
  shingles(String(right ?? '').slice(0, 1200), 5));
export function parseDate(value, now = new Date()) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  let date = new Date(text);
  if (Number.isNaN(+date)) {
    const parts = /(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})/.exec(text);
    if (!parts) return null;
    date = new Date(Date.UTC(+parts[1], +parts[2] - 1, +parts[3]));
  }
  if (Number.isNaN(+date)) return null;
  if (date.getUTCFullYear() < 2015 || +date > +now + 2 * 86400000) return null;
  return date.toISOString();
}
const TRACKING = new Set(['fbclid', 'gclid', 'yclid', 'msclkid', 'spm', 'share_token', 'share_source', 'share_medium']);
const WECHAT_TRACKING = new Set(['from', 'isappinstalled', 'scene', 'srcid', 'sharer_sharetime', 'sharer_shareid',
  'clicktime', 'enterid', 'ascene', 'devicetype', 'nettype', 'pass_ticket', 'wx_header', 'exportkey', 'acctmode', 'fontgear']);
export function canonical(input, base) {
  const url = webUrl(input, base);
  // SPA hash routes carry the article identity; ordinary page anchors do not.
  const routeHash = /^#!?\//.test(url.hash) ? url.hash : '';
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || TRACKING.has(key) || (url.hostname === 'mp.weixin.qq.com' && WECHAT_TRACKING.has(key))) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  url.hash = routeHash;
  return url.href;
}
export const plain = html => load(String(html ?? '')).text().replace(/\s+/g, ' ').trim();
export function classify(text) {
  if (/校园招聘|校招|应届|\d{4}届/.test(text)) return 'campus';
  if (/宣讲会|双选会|招聘会/.test(text)) return 'event';
  return /招聘|招录|人才引进/.test(text) ? 'recruitment' : 'unknown';
}
const array = value => value == null ? [] : Array.isArray(value) ? value : [value];
export function parseFeed(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('INVALID_FEED');
  const data = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false }).parse(xml);
  if (!data.rss && !data.feed) throw new Error('INVALID_FEED');
  return array(data.rss?.channel?.item ?? data.feed?.entry).map(item => {
    const links = array(item.link);
    const link = links.find(l => typeof l === 'object' && (!l['@_rel'] || l['@_rel'] === 'alternate'));
    return { url: typeof item.link === 'string' ? item.link : link?.['@_href'], title: plain(item.title?.['#text'] ?? item.title),
      text: plain(item['content:encoded'] ?? item.content?.['#text'] ?? item.content ?? item.description ?? item.summary),
      hasContent: Boolean(item['content:encoded'] || item.content),
      publishedAt: parseDate(item.pubDate ?? item.published ?? item.updated ?? null) };
  }).filter(item => item.url);
}
function pagePublishedAt($) {
  const meta = $('meta[property="article:published_time"],meta[name="publishdate"],meta[name="pubdate"],meta[name="date"],meta[itemprop="datePublished"]').first().attr('content');
  if (meta) return parseDate(meta);
  const jsonLd = $('script[type="application/ld+json"]').toArray().map(element => $(element).text()).join('\n');
  const declared = /"datePublished"\s*:\s*"([^"]+)"/.exec(jsonLd);
  if (declared) return parseDate(declared[1]);
  const time = $('time[datetime]').first().attr('datetime');
  if (time) return parseDate(time);
  return parseDate($('#publish_time').first().text());
}
export function parsePage(html, url) {
  const $ = load(html);
  const publishedAt = pagePublishedAt($);
  $('script,style,noscript,nav,footer,header').remove();
  const title = plain($('h1').first().text() || $('title').text());
  const body = $('#js_content, article, main, .wp_articlecontent, .v_news_content').first();
  const text = plain(body.length ? body.text() : $('body').text());
  if (text.length < 80 || /环境异常|访问过于频繁|完成安全验证|Just a moment/.test(title + text.slice(0, 200))) throw new Error('CONTENT_UNAVAILABLE');
  const links = [];
  $('a[href]').each((_i, el) => {
    if (!/招聘|校招|应届|宣讲|人才/.test($(el).text())) return;
    try { const link = canonical($(el).attr('href'), url); if (new URL(link).origin === new URL(url).origin && !/\.(pdf|docx?|xlsx?|zip)(\?|$)/i.test(link)) links.push(link); } catch {}
  });
  return { url: canonical(url), title, text, publishedAt, links: [...new Set(links)] };
}
export function matchWechat(payload, name) {
  const rows = Array.isArray(payload) ? payload : payload?.data?.list ?? payload?.data?.items ?? payload?.data ?? payload?.items;
  if (!Array.isArray(rows)) throw new Error('WERSS_RESPONSE_CHANGED');
  const matches = rows.filter(row => (row.mp_name ?? row.name ?? row.title)?.trim() === name.trim());
  if (matches.length !== 1) throw new Error(matches.length ? 'AMBIGUOUS_SUBSCRIPTION' : 'SUBSCRIPTION_MISSING');
  return matches[0];
}
const locate = (value, path) => typeof path === 'string'
  ? path.split('.').filter(Boolean).reduce((current, key) => current?.[key], value)
  : undefined;
export const pathValue = locate;
export function parseSitemap(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('INVALID_SITEMAP');
  const data = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true }).parse(xml);
  const urls = array(data.urlset?.url).map(entry => typeof entry.loc === 'object' ? entry.loc?.['#text'] : entry.loc)
    .filter(Boolean).map(String);
  const sitemaps = array(data.sitemapindex?.sitemap).map(entry => typeof entry.loc === 'object' ? entry.loc?.['#text'] : entry.loc)
    .filter(Boolean).map(String);
  if (!urls.length && !sitemaps.length) throw new Error('INVALID_SITEMAP');
  return { urls, sitemaps };
}
export function parseApi(payload, source = {}) {
  const candidates = [locate(payload, source.itemsPath), payload, payload?.data,
    payload?.data?.items, payload?.data?.list, payload?.items, payload?.list];
  const rows = candidates.find(Array.isArray);
  if (!rows) throw new Error('INVALID_API_RESPONSE');
  const template = (value, row) => String(value).replace(/\{([^}]+)\}/g,
    (_match, key) => String(locate(row, key) ?? ''));
  return rows.map(row => {
    const url = source.urlTemplate ? template(source.urlTemplate, row) : locate(row, source.urlField ?? 'url');
    const title = source.titleTemplate ? template(source.titleTemplate, row)
      : plain(locate(row, source.titleField ?? 'title') ?? '') || (typeof url === 'string' ? url : '');
    const body = source.bodyField ? locate(row, source.bodyField) : null;
    const text = body == null ? '' : plain(body);
    return { url: typeof url === 'string' ? url : null, title, text, hasContent: text.length >= 80,
      publishedAt: parseDate(locate(row, source.publishedField ?? 'publishedAt')) };
  }).filter(item => item.url);
}
export function due(now, schedule, lastDay) {
  const local = new Date(+now + 8 * 3600000).toISOString();
  return local.slice(0, 10) !== lastDay && local.slice(11, 16) >= schedule;
}
