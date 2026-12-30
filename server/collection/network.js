import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import ipaddr from 'ipaddr.js';
import robotsParser from 'robots-parser';

export function publicAddress(address) {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
}
export function webUrl(input, base) {
  const url = new URL(input, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('INVALID_URL');
  return url;
}
export function createNetwork(limits) {
  const last = new Map();
  const robots = new Map();
  async function checkPublic(input) {
    const url = webUrl(input);
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
    if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw new Error('NON_PUBLIC_ADDRESS');
  }
  async function get(input, { trustedOrigin, headers = {}, method = 'GET', body, etag, lastModified, redirects = 0, respectRobots = false } = {}) {
    const url = webUrl(input);
    const trimmedMethod = String(method).toUpperCase();
    if (!['GET', 'POST'].includes(trimmedMethod)) throw new Error('INVALID_METHOD');
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const trusted = trustedOrigin && url.origin === trustedOrigin;
    if (trustedOrigin && !trusted) throw new Error('CROSS_ORIGIN_SERVICE');
    if (redirects > 4) throw new Error('REDIRECT_LIMIT');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await lookup(host, { all: true });
    if (!addresses.length || (!trusted && addresses.some(a => !publicAddress(a.address)))) throw new Error('NON_PUBLIC_ADDRESS');
    const delay = Math.max(0, (last.get(url.origin) ?? 0) + limits.requestDelayMs - Date.now());
    if (delay) await new Promise(r => setTimeout(r, delay));
    last.set(url.origin, Date.now());
    const selected = addresses[0];
    const conditional = {};
    if (etag) conditional['If-None-Match'] = etag;
    if (lastModified) conditional['If-Modified-Since'] = lastModified;
    const requestHeaders = { 'User-Agent': 'CampusCollection/1.0', ...headers, ...conditional };
    if (payload) {
      if (!Object.keys(requestHeaders).some(key => key.toLowerCase() === 'content-type')) requestHeaders['Content-Type'] = 'application/json';
      requestHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const result = await new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        method: trimmedMethod,
        headers: requestHeaders,
        lookup: (_hostname, options, callback) => options?.all
          ? callback(null, [selected]) : callback(null, selected.address, selected.family),
      }, res => {
        const chunks = []; let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > limits.maxBytes) { req.destroy(new Error('BODY_LIMIT')); return; }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const encoding = /charset=["']?([\w-]+)/i.exec(String(res.headers['content-type'] ?? '') + ' ' + buffer.subarray(0, 2048).toString('ascii'))?.[1] ?? 'utf-8';
          try { resolve({ status: res.statusCode, headers: res.headers, body: new TextDecoder(encoding).decode(buffer), url: url.href }); }
          catch { reject(new Error('UNSUPPORTED_ENCODING')); }
        });
      });
      const timer = setTimeout(() => req.destroy(new Error('REQUEST_TIMEOUT')), limits.timeoutMs);
      req.on('error', reject); req.on('close', () => clearTimeout(timer)); req.end(payload ?? undefined);
    });
    if ([301, 302, 303, 307, 308].includes(result.status)) {
      if (!result.headers.location) throw new Error('REDIRECT_WITHOUT_LOCATION');
      if (trimmedMethod !== 'GET') throw new Error('POST_REDIRECT');
      // Never forward API secrets through redirects.
      if (Object.keys(headers).length) throw new Error('AUTH_REDIRECT');
      const next = webUrl(result.headers.location, url).href;
      if (respectRobots) return page(next, redirects + 1);
      return get(next, { trustedOrigin, redirects: redirects + 1 });
    }
    return result;
  }
  async function page(input, redirects = 0, etag, lastModified) {
    const url = webUrl(input);
    if (!robots.has(url.origin)) {
      const response = await get(new URL('/robots.txt', url).href);
      if (response.status !== 404 && response.status !== 410 && response.status !== 200) throw new Error('ROBOTS_UNAVAILABLE');
      robots.set(url.origin, robotsParser(new URL('/robots.txt', url).href, response.status === 200 ? response.body : ''));
    }
    if (robots.get(url.origin).isAllowed(url.href, 'CampusCollection') === false) throw new Error('ROBOTS_DENIED');
    const response = await get(url.href, { respectRobots: true, redirects, etag, lastModified });
    if (response.status === 304) return response;
    if (response.status !== 200) throw new Error('HTTP_' + response.status);
    return response;
  }
  return { get, page, checkPublic };
}
