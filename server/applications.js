import { createHash, randomUUID } from 'node:crypto';
import { pool, transaction } from './db.js';
import { ApiError, applicationFields, asApplication, calendarDate, care, cleanText, invalid, missing, sourceUrl, stages, today, uuid } from './domain.js';
import { requireUser } from './auth.js';

const conflict = (code) => new ApiError(409, code, code === 'VERSION_CONFLICT' ? '记录已更新，请重新加载。' : '此次提交与先前请求不一致。');
const writable = { company: 'company', title: 'title', sourceUrl: 'source_url', note: 'note', appliedOn: 'applied_on', stageOn: 'stage_on', stage: 'stage', stageRound: 'stage_round' };
const owns = (object, key) => Object.hasOwn(object, key);
function input(body, allowed) {
  if (!body || Array.isArray(body) || typeof body !== 'object') throw invalid('body');
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw invalid(key);
}
function appliedDate(value, now) {
  if (!calendarDate(value) || value > today(now)) throw invalid('appliedOn');
  return value;
}
function fields(body, now) {
  const data = {};
  for (const [key, column] of Object.entries(writable)) {
    if (!owns(body, key)) continue;
    const value = body[key];
    switch (key) {
      case 'company':
      case 'title': data[column] = cleanText(value, key, 120); break;
      case 'sourceUrl': data[column] = sourceUrl(value); break;
      case 'note': data[column] = cleanText(value, key, 2000, true); break;
      case 'appliedOn': data[column] = appliedDate(value, now); break;
      case 'stageOn':
        if (!calendarDate(value)) throw invalid(key);
        data[column] = value;
        break;
      case 'stage':
        if (!stages.includes(value)) throw invalid(key);
        data[column] = value;
        break;
      case 'stageRound':
        if (value !== null && (!Number.isInteger(value) || value < 1 || value > 2147483647)) throw invalid(key);
        data[column] = value;
        break;
    }
  }
  return data;
}
async function owned(db, req) {
  if (!uuid(req.params.id)) throw missing();
  const result = await db.query(`SELECT ${applicationFields} FROM applications WHERE id=$1 AND user_id=$2`, [req.params.id, req.user.id]);
  if (!result.rowCount) throw missing();
  return result.rows[0];
}
function checkVersion(row, version) {
  if (!Number.isSafeInteger(version) || version < 1) throw invalid('version');
  if (row.version !== version) throw conflict('VERSION_CONFLICT');
}
async function lockAccount(db, userId) {
  await db.query('SELECT user_id FROM care_preferences WHERE user_id=$1 FOR UPDATE', [userId]);
}
async function write(req, res, now, normalized, run) {
  const key = cleanText(req.get('Idempotency-Key'), 'Idempotency-Key', 128);
  const operation = req.method + ' ' + req.path;
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  const userId = req.user.id;
  const result = await transaction(async (db) => {
    await lockAccount(db, userId);
    const params = [userId, operation, key];
    await db.query('DELETE FROM idempotency WHERE user_id=$1 AND expires_at<=$2', [userId, now]);
    const { rows: [prior] } = await db.query('SELECT * FROM idempotency WHERE user_id=$1 AND operation=$2 AND key=$3', params);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw conflict('IDEMPOTENCY_CONFLICT');
      if (!prior.application_id) throw missing();
      return { status: prior.status, body: prior.response };
    }
    const result = await run(db);
    await db.query('INSERT INTO idempotency VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [...params, fingerprint, result.body.application.id, { ...result.body, care: null }, result.status, new Date(+now + 86400000)]);
    return result;
  });
  res.status(result.status).json(result.body);
}
async function event(db, id, kind, from, to, now, day, round) {
  const eventId = randomUUID();
  await db.query('INSERT INTO application_events(id,application_id,kind,from_stage,to_stage,occurred_at,effective_on,stage_round) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [eventId, id, kind, from, to, now, day, round ?? null]);
  return eventId;
}

function progressInput(body, now) {
  const data = fields(body, now);
  if (!owns(data, 'stage')) throw invalid('stage');
  if (!owns(data, 'stage_on')) throw invalid('stageOn');
  data.stage_round ??= null;
  if (data.stage_round !== null && !['assessment', 'interview'].includes(data.stage)) throw invalid('stageRound');
  return data;
}

async function validateEventDates(db, id, appliedOn) {
  const result = await db.query("SELECT 1 FROM application_events WHERE application_id=$1 AND kind<>'created' AND effective_on<$2 LIMIT 1", [id, appliedOn]);
  if (result.rowCount) throw invalid('appliedOn');
}

async function recompute(db, id, now) {
  // Effective dates determine the current state. Sequence resolves same-day entries.
  await db.query(`WITH ordered AS (
    SELECT id, lag(to_stage) OVER (ORDER BY effective_on,sequence) AS previous
    FROM application_events WHERE application_id=$1
  ) UPDATE application_events e SET from_stage=ordered.previous FROM ordered WHERE e.id=ordered.id`, [id]);
  const { rows: [latest] } = await db.query(
    'SELECT * FROM application_events WHERE application_id=$1 ORDER BY effective_on DESC,sequence DESC LIMIT 1', [id]);
  const { rows: [row] } = await db.query(
    `UPDATE applications SET stage=$2,stage_on=$3,stage_round=$4,updated_at=$5,version=version+1
     WHERE id=$1 RETURNING ${applicationFields}`, [id, latest.to_stage, latest.effective_on, latest.stage_round, now]);
  return row;
}

async function progressCare(db, req, before, row, key, now) {
  if (row.stage_on > today(now) || row.stage === before.stage || !['applied', 'offer', 'rejected'].includes(row.stage)) return null;
  return care(db, req.user.id, now, () => ({ applicationId: row.id, key, kind: row.stage }));
}

export function installApplications(router, clock) {
  router.use('/applications', requireUser);
  router.get('/applications/timeline', async (req, res) => {
    const { rows } = await pool.query(`
      SELECT a.id AS "applicationId", a.company, a.title AS "jobTitle", x.*
      FROM applications a CROSS JOIN LATERAL (
        SELECT a.id, a.stage_on::text AS day, 'stage' AS kind, NULL::text AS title,
          a.stage AS stage, NULL::text AS "fromStage", a.stage_round AS "stageRound",
          COALESCE((SELECT MAX(e.occurred_at) FROM application_events e WHERE e.application_id=a.id), a.created_at) AS "createdAt"
        UNION ALL
        SELECT m.id, m.day::text, m.kind, m.title, NULL, NULL, NULL::integer, m.created_at
        FROM application_timeline_entries m WHERE m.application_id=a.id
      ) x WHERE a.user_id=$1 ORDER BY x.day, x."createdAt", x.id`, [req.user.id]);
    res.json({ items: rows, today: today(clock()) });
  });
  router.post('/applications/:id/timeline', async (req, res) => {
    input(req.body, ['day', 'kind', 'title']);
    const { day, kind } = req.body;
    if (!calendarDate(day)) throw invalid('day');
    if (!['status', 'action'].includes(kind)) throw invalid('kind');
    const title = cleanText(req.body.title, 'title', 120);
    const row = await transaction(async db => {
      const application = await owned(db, req);
      const { rows } = await db.query(`INSERT INTO application_timeline_entries(id, application_id, day, kind, title)
        SELECT $1, id, $2, $3, $4 FROM applications WHERE id=$5 AND user_id=$6 FOR KEY SHARE
        RETURNING id`, [randomUUID(), day, kind, title, application.id, req.user.id]);
      if (!rows.length) throw missing();
      return rows[0];
    });
    res.status(201).json(row);
  });
  router.delete('/applications/:id/timeline/:entryId', async (req, res) => {
    if (!uuid(req.params.id) || !uuid(req.params.entryId)) throw missing();
    const result = await pool.query(`DELETE FROM application_timeline_entries m USING applications a
      WHERE m.id=$1 AND m.application_id=a.id AND a.id=$2 AND a.user_id=$3`,
    [req.params.entryId, req.params.id, req.user.id]);
    if (!result.rowCount) throw missing();
    res.status(204).end();
  });
  router.get('/applications', async (req, res) => {
    const { stage } = req.query;
    if (stage !== undefined && !stages.includes(stage)) throw invalid('stage');
    const { rows } = await pool.query(`SELECT ${applicationFields} FROM applications WHERE user_id=$1 ORDER BY updated_at DESC,id`, [req.user.id]);
    const items = rows.filter((row) => !stage || row.stage === stage).map(asApplication);
    res.json({ items, total: items.length, appliedCount: rows.length });
  });
  router.get('/applications/:id', async (req, res) => {
    const snapshot = await transaction(async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const application = asApplication(await owned(db, req));
      const { rows: events } = await db.query(
        'SELECT id,kind,from_stage AS "fromStage",to_stage AS "toStage",stage_round AS "stageRound",sequence::float8 AS sequence,occurred_at AS "occurredAt",effective_on::text AS "effectiveOn" FROM application_events WHERE application_id=$1 ORDER BY effective_on,sequence',
        [application.id]);
      return { application, events };
    });
    res.json(snapshot);
  });
  router.post('/applications', async (req, res) => {
    const now = clock();
    const body = req.body;
    input(body, ['jobId', 'appliedOn', 'company', 'title', 'sourceUrl', 'note', 'stage', 'stageOn', 'stageRound']);
    const linked = owns(body, 'jobId');
    if (linked && !uuid(body.jobId)) throw invalid('jobId');
    if (linked) input(body, ['jobId', 'appliedOn']);
    const data = fields(body, now);
    if (!owns(body, 'appliedOn')) throw invalid('appliedOn');
    if (!linked && !data.company) throw invalid('company');
    if (!linked && !data.title) throw invalid('title');
    if (data.stage_round != null && !['assessment', 'interview'].includes(data.stage)) throw invalid('stageRound');
    data.stage_on ??= (data.stage ?? 'applied') === 'applied' ? data.applied_on : today(now);
    if (data.stage_on < data.applied_on) throw invalid('stageOn');
    await write(req, res, now, { jobId: linked ? body.jobId : null, ...data }, async (db) => {
      const userId = req.user.id;
      const jobId = linked ? body.jobId : null;
      if (linked) {
        const { rows: [existing] } = await db.query(`SELECT ${applicationFields} FROM applications WHERE user_id=$1 AND job_id=$2`, [userId, jobId]);
        if (existing) return { status: 200, body: { application: asApplication(existing), care: null } };
        const { rows: [job] } = await db.query('SELECT data FROM jobs WHERE id=$1', [jobId]);
        if (!job) throw missing();
        Object.assign(data, { company: job.data.company, title: job.data.title, source_url: job.data.sourceUrl });
      }
      const id = randomUUID();
      const stage = data.stage ?? 'applied';
      const { rows: [row] } = await db.query(
        `INSERT INTO applications(id,user_id,job_id,company,title,source_url,note,applied_on,stage,created_at,updated_at,stage_on,stage_round)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12) RETURNING ${applicationFields}`,
        [id, userId, jobId, data.company, data.title, data.source_url ?? null, data.note ?? null, data.applied_on, stage, now, data.stage_on, data.stage_round ?? null]);
      let key = await event(db, id, 'created', null, 'applied', now, data.applied_on, null);
      if (stage !== 'applied' || data.stage_on !== data.applied_on) {
        key = await event(db, id, 'stage_changed', 'applied', stage, now, data.stage_on, data.stage_round);
      }
      const message = data.stage_on <= today(now) && ['applied', 'offer', 'rejected'].includes(stage)
        ? await care(db, userId, now, () => ({ applicationId: id, key, kind: stage })) : null;
      return { status: 201, body: { application: asApplication(row), care: message } };
    });
  });
  router.patch('/applications/:id', async (req, res) => {
    const now = clock();
    input(req.body, [...Object.keys(writable), 'version']);
    const data = fields(req.body, now);
    await write(req, res, now, { ...data, version: req.body.version }, async (db) => {
      const before = await owned(db, req);
      checkVersion(before, req.body.version);
      const targetStage = data.stage ?? before.stage;
      if (data.stage && data.stage !== before.stage && !owns(data, 'stage_round')) data.stage_round = null;
      if (data.stage_round != null && !['assessment', 'interview'].includes(targetStage)) throw invalid('stageRound');
      const stageChanged = targetStage !== before.stage || owns(data, 'stage_round') && data.stage_round !== before.stage_round;
      if (stageChanged && !owns(data, 'stage_on')) data.stage_on = today(now);
      const appliedOn = data.applied_on ?? before.applied_on;
      if (owns(data, 'applied_on')) await validateEventDates(db, before.id, appliedOn);
      const requestedProgress = stageChanged || owns(data, 'stage_on') && data.stage_on !== before.stage_on;
      if (requestedProgress && (data.stage_on ?? before.stage_on) < appliedOn) throw invalid('stageOn');
      const changes = Object.entries(data).filter(([key, value]) => before[key] !== value);
      if (!changes.length) return { status: 200, body: { application: asApplication(before), care: null } };
      const baseChanges = changes.filter(([key]) => !['stage', 'stage_on', 'stage_round'].includes(key));
      if (baseChanges.length) {
        const params = [before.id];
        const setters = baseChanges.map(([column, value]) => {
          params.push(value);
          return column + '=$' + params.length;
        });
        await db.query('UPDATE applications SET ' + setters.join(',') + ' WHERE id=$1', params);
      }
      if (owns(data, 'applied_on') && data.applied_on !== before.applied_on) {
        await db.query("UPDATE application_events SET effective_on=$2 WHERE application_id=$1 AND kind='created'", [before.id, appliedOn]);
      }
      let key = null;
      if (requestedProgress) {
        key = await event(db, before.id, 'stage_changed', before.stage, targetStage, now,
          data.stage_on ?? before.stage_on, owns(data, 'stage_round') ? data.stage_round : before.stage_round);
      }
      const row = await recompute(db, before.id, now);
      const message = key ? await progressCare(db, req, before, row, key, now) : null;
      return { status: 200, body: { application: asApplication(row), care: message } };
    });
  });
  router.post('/applications/:id/events', async (req, res) => {
    const now = clock();
    input(req.body, ['version', 'stage', 'stageOn', 'stageRound']);
    const data = progressInput(req.body, now);
    await write(req, res, now, { ...data, version: req.body.version }, async db => {
      const before = await owned(db, req);
      checkVersion(before, req.body.version);
      if (data.stage_on < before.applied_on) throw invalid('stageOn');
      if (data.stage === before.stage && data.stage_on === before.stage_on && data.stage_round === before.stage_round) {
        return { status: 200, body: { application: asApplication(before), care: null } };
      }
      const duplicate = await db.query(`SELECT 1 FROM application_events WHERE application_id=$1
        AND to_stage=$2 AND effective_on=$3 AND stage_round IS NOT DISTINCT FROM $4 LIMIT 1`,
      [before.id, data.stage, data.stage_on, data.stage_round]);
      if (duplicate.rowCount) return { status: 200, body: { application: asApplication(before), care: null } };
      const key = await event(db, before.id, 'stage_changed', before.stage, data.stage, now, data.stage_on, data.stage_round);
      const row = await recompute(db, before.id, now);
      const message = await progressCare(db, req, before, row, key, now);
      return { status: 201, body: { application: asApplication(row), care: message } };
    });
  });
  async function changeEvent(req, res, remove) {
    const now = clock();
    input(req.body, remove ? ['version'] : ['version', 'stage', 'stageOn', 'stageRound']);
    const data = remove ? {} : progressInput(req.body, now);
    await write(req, res, now, { ...data, version: req.body.version }, async db => {
      const before = await owned(db, req);
      checkVersion(before, req.body.version);
      if (!uuid(req.params.eventId)) throw missing();
      const { rows: [existing] } = await db.query(
        'SELECT *,effective_on::text AS effective_on FROM application_events WHERE id=$1 AND application_id=$2',
        [req.params.eventId, before.id]);
      if (!existing) throw missing();
      if (!remove && existing.kind === 'created') {
        throw new ApiError(422, 'VALIDATION_ERROR', '请在基础资料中修改实际投递日期。', { stageOn: '投递起点由实际投递日期维护' });
      }
      if (remove) {
        if (existing.kind === 'created') throw invalid('eventId');
        await db.query('DELETE FROM application_events WHERE id=$1', [existing.id]);
      } else {
        if (data.stage_on < before.applied_on) throw invalid('stageOn');
        if (data.stage === existing.to_stage && data.stage_on === existing.effective_on && data.stage_round === existing.stage_round) {
          return { status: 200, body: { application: asApplication(before), care: null } };
        }
        await db.query('UPDATE application_events SET to_stage=$2,effective_on=$3,stage_round=$4 WHERE id=$1',
          [existing.id, data.stage, data.stage_on, data.stage_round]);
      }
      const row = await recompute(db, before.id, now);
      return { status: 200, body: { application: asApplication(row), care: null } };
    });
  }
  router.patch('/applications/:id/events/:eventId', (req, res) => changeEvent(req, res, false));
  router.delete('/applications/:id/events/:eventId', (req, res) => changeEvent(req, res, true));
  router.delete('/applications/:id', async (req, res) => {
    await transaction(async (db) => {
      await lockAccount(db, req.user.id);
      const row = await owned(db, req);
      const tag = req.get('If-Match');
      checkVersion(row, /^"[1-9]\d*"$/.test(tag) ? Number(tag.slice(1, -1)) : NaN);
      await db.query("UPDATE idempotency SET response='{}'::jsonb WHERE application_id=$1", [row.id]);
      await db.query('DELETE FROM applications WHERE id=$1', [row.id]);
    });
    res.status(204).end();
  });

  router.use('/care', requireUser);
  router.get('/care/preferences', async (req, res) => {
    const { rows: [prefs] } = await pool.query('SELECT mode FROM care_preferences WHERE user_id=$1', [req.user.id]);
    res.json(prefs);
  });
  router.put('/care/preferences', async (req, res) => {
    input(req.body, ['mode']);
    const { mode } = req.body;
    if (!['enabled', 'muted', 'hidden'].includes(mode)) throw invalid('mode');
    await pool.query('UPDATE care_preferences SET mode=$2 WHERE user_id=$1', [req.user.id, mode]);
    res.json({ mode });
  });
  router.post('/care/waiting-check', async (req, res) => {
    const now = clock();
    const userId = req.user.id;
    const message = await transaction((db) => care(db, userId, now, async () => {
      const { rows: [row] } = await db.query(
        `SELECT a.id FROM applications a WHERE a.user_id=$1 AND a.stage='applied' AND a.applied_on <= $2::date-7
         AND NOT EXISTS (SELECT 1 FROM application_events e WHERE e.application_id=a.id AND e.kind='stage_changed')
         AND NOT EXISTS (SELECT 1 FROM care_deliveries d WHERE d.dedupe_key='waiting:' || a.id::text)
         ORDER BY a.applied_on,a.id LIMIT 1`, [userId, today(now)]);
      return row && { applicationId: row.id, key: 'waiting:' + row.id, kind: 'waiting' };
    }));
    res.json({ care: message });
  });
}
