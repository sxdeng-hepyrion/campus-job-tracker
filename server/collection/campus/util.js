import { load } from 'cheerio';
import { parseDate } from '../parse.js';

const pad = value => String(value).padStart(2, '0');
const HOUR = 3600000;

/** Convert supported Chinese-site timestamps to ISO. Naive timestamps are Beijing time. */
export function toIso(value, now = new Date()) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' || /^\d{10}$/.test(String(value).trim())) {
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
    return parseDate(new Date(timestamp * 1000).toISOString(), now);
  }
  const text = String(value).trim();
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (parts) {
    const [, year, month, day, hour = '0', minute = '0', second = '0'] = parts;
    const normalized = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+08:00`;
    return parseDate(normalized, now);
  }
  return parseDate(text, now);
}

export function inWindow(iso, since, now) {
  if (!iso) return false;
  const timestamp = Date.parse(iso);
  // Date-only sources can legitimately be one day ahead after timezone conversion.
  return Number.isFinite(timestamp) && timestamp >= +since && timestamp <= +now + 86400000;
}

export function keptInWindow(value, since, now) {
  const iso = toIso(value, now);
  return inWindow(iso, since, now) ? iso : null;
}

export function beijingDay(instant) {
  return new Date(+instant + 8 * HOUR).toISOString().slice(0, 10);
}

export function htmlToText(html) {
  const $ = load(String(html ?? ''));
  $('script,style,noscript,template').remove();
  $('br').replaceWith('\n');
  $('p,div,li,tr,h1,h2,h3,h4,h5,h6,section,article').each((_index, element) => {
    $(element).append('\n');
  });
  return $.text().replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

export async function requestJson(network, url, options = {}) {
  const { method = 'GET', headers = {}, form, json, body } = options;
  const requestHeaders = { ...headers };
  let payload = body;
  if (form != null) {
    payload = new URLSearchParams(Object.entries(form)
      .filter(([, value]) => value != null)
      .map(([key, value]) => [key, String(value)])).toString();
    if (!Object.keys(requestHeaders).some(key => key.toLowerCase() === 'content-type')) {
      requestHeaders['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    }
  } else if (json != null) {
    payload = json;
    if (!Object.keys(requestHeaders).some(key => key.toLowerCase() === 'content-type')) {
      requestHeaders['content-type'] = 'application/json;charset=UTF-8';
    }
  }
  const response = await network.get(url, { method, headers: requestHeaders, body: payload });
  if (response.status !== 200) throw new Error('HTTP_' + response.status);
  try {
    return JSON.parse(response.body);
  } catch {
    throw new Error('INVALID_JSON');
  }
}

export function selectFeeds(source, feeds) {
  if (!Array.isArray(source.feeds)) return feeds;
  const wanted = new Set(source.feeds.map(String));
  const known = new Set(feeds.map(feed => feed.key));
  if ([...wanted].some(key => !known.has(key))) throw new Error('UNKNOWN_CAMPUS_FEED');
  return feeds.filter(feed => wanted.has(feed.key));
}
