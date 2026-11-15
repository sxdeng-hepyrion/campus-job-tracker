import { pool } from './db.js';
import { asJob, boundary, invalid, missing, uuid } from './domain.js';

function multiselect(query, key) {
  const value = query[key];
  const values = value == null ? [] : Array.isArray(value) ? value : [value];
  if (values.some((item) => typeof item !== 'string' || !item || item.length > 120)) throw invalid(key);
  return values;
}

function integer(value, key, fallback, limit) {
  if (value === undefined) return fallback;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > limit) throw invalid(key);
  return parsed;
}

export function installJobs(router, clock) {
  router.get('/jobs', async (req, res) => {
    const { q = '', sort = 'newest', hideClosed = 'true' } = req.query;
    if (typeof q !== 'string' || q.length > 240) throw invalid('q');
    if (!['newest', 'deadline'].includes(sort)) throw invalid('sort');
    if (!['true', 'false'].includes(hideClosed)) throw invalid('hideClosed');
    const cities = multiselect(req.query, 'cities');
    const industries = multiselect(req.query, 'industries');
    const cohorts = multiselect(req.query, 'cohorts');
    const page = integer(req.query.page, 'page', 1, Number.MAX_SAFE_INTEGER);
    const size = integer(req.query.pageSize, 'pageSize', 24, 100);
    const now = clock();
    const needle = q.trim().toLowerCase();
    const { rows } = await pool.query('SELECT * FROM jobs ORDER BY imported_at DESC,id');
    const jobs = rows.map((row) => asJob(row, now));
    const facets = {
      cities: [...new Set(jobs.flatMap((job) => job.cities))].sort(),
      industries: [...new Set(jobs.map((job) => job.industry))].sort(),
      cohorts: [...new Set(jobs.map((job) => job.cohort))].sort(),
    };
    const matching = jobs.filter((job) => (
      (hideClosed === 'false' || job.status !== 'closed') &&
      (!needle || [job.company, job.title].some((field) => field.toLowerCase().includes(needle))) &&
      (!cities.length || cities.some((city) => job.cities.includes(city))) &&
      (!industries.length || industries.includes(job.industry)) &&
      (!cohorts.length || cohorts.includes(job.cohort))
    ));
    if (sort === 'deadline') matching.sort((a, b) =>
      (boundary(a.deadline, true) ?? Infinity) - (boundary(b.deadline, true) ?? Infinity) || a.id.localeCompare(b.id));
    res.json({ items: matching.slice((page - 1) * size, page * size), total: matching.length,
      openCount: jobs.filter((job) => job.status === 'open').length, facets });
  });
  router.get('/jobs/:id', async (req, res) => {
    if (!uuid(req.params.id)) throw missing();
    const { rows: [job] } = await pool.query('SELECT * FROM jobs WHERE id=$1', [req.params.id]);
    if (!job) throw missing();
    res.json(asJob(job, clock()));
  });
}
