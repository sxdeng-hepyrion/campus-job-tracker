// Region/industry target profiles and their search-query expansion.
export const DEFAULT_QUERIES = [
  '{region} {industry} {cohort}届 校园招聘',
  '{region} {industry} 校园招聘 {year}',
  '{region} {industry} 校招 应届 招聘',
];
export const FRESHNESS = new Set(['pd', 'pw', 'pm', 'py']);

function list(value, name, max, maxLength) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) throw new Error('INVALID_TARGET_' + name);
  return value.map(item => String(item).trim()).filter(Boolean).map(item => {
    if (item.length > maxLength) throw new Error('INVALID_TARGET_' + name);
    return item;
  });
}
export function normalizeTarget(input = {}) {
  const region = String(input.region ?? '').trim();
  const industry = String(input.industry ?? '').trim();
  if (!region && !industry) throw new Error('TARGET_REQUIRED');
  if (region.length > 40 || industry.length > 40) throw new Error('INVALID_TARGET_NAME');
  const keywords = list(input.keywords, 'KEYWORDS', 10, 20);
  const queries = list(input.queries, 'QUERIES', 10, 300);
  const freshness = input.freshness ?? 'pm';
  if (!FRESHNESS.has(freshness)) throw new Error('INVALID_TARGET_FRESHNESS');
  const freshnessDays = input.freshnessDays ?? 30;
  if (!Number.isInteger(freshnessDays) || freshnessDays < 1 || freshnessDays > 90) throw new Error('INVALID_TARGET_DAYS');
  const minRelevance = input.minRelevance ?? 2;
  if (!Number.isInteger(minRelevance) || minRelevance < 0 || minRelevance > 5) throw new Error('INVALID_TARGET_RELEVANCE');
  return { id: [region, industry].filter(Boolean).join('|'), region, industry, keywords, queries, freshness, freshnessDays, minRelevance };
}
export function targetQueries(target, year) {
  const templates = target.queries.length ? target.queries : DEFAULT_QUERIES;
  return templates.map(template => template
    .replaceAll('{region}', target.region)
    .replaceAll('{industry}', target.industry)
    .replaceAll('{year}', String(year))
    .replaceAll('{cohort}', String(year + 1))
    .replace(/\s+/g, ' ').trim());
}
export function relevance(article, target) {
  const title = String(article.title ?? '').toLowerCase();
  const body = String(article.text ?? '').toLowerCase();
  const all = title + ' ' + body;
  let score = 0;
  if (target.region) score += title.includes(target.region.toLowerCase()) ? 2 : body.includes(target.region.toLowerCase()) ? 1 : 0;
  if (target.industry) score += title.includes(target.industry.toLowerCase()) ? 2 : body.includes(target.industry.toLowerCase()) ? 1 : 0;
  score += Math.min(target.keywords.filter(keyword => all.includes(keyword.toLowerCase())).length, 2);
  if (/校园招聘|校招|应届|\d{4}届/.test(all)) score += 1;
  return Math.min(score, 5);
}
export function freshnessOf(publishedAt, now, freshnessDays) {
  if (!publishedAt) return 'unknown';
  const age = (+now - +new Date(publishedAt)) / 86400000;
  if (!Number.isFinite(age) || age < -2) return 'unknown';
  return age <= freshnessDays ? 'fresh' : 'stale';
}
