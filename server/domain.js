import { randomUUID } from 'node:crypto';

export class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    Object.assign(this, { status, code, fields });
  }
}

export const invalid = (field) => new ApiError(422, 'VALIDATION_ERROR', '请检查输入内容。', { [field]: '无效或缺失' });
export const missing = () => new ApiError(404, 'NOT_FOUND', '找不到这条记录。');
export const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export const stages = ['applied', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'];
export const today = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(date);
export function calendarDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value.slice(0,4) !== '0000'
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}
export function cleanText(value, field, max, optional = false) {
  if (optional && (value == null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw invalid(field);
  return value.trim();
}
export function sourceUrl(value, optional = true) {
  const url = cleanText(value, 'sourceUrl', 2048, optional);
  if (!url) return null;
  if (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) throw invalid('sourceUrl');
  return url;
}
export function validTime(value) {
  return calendarDate(value) || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && calendarDate(value.slice(0,10)) && Number.isFinite(Date.parse(value)));
}
export function boundary(value, end = false) {
  if (!value) return null;
  if (!calendarDate(value)) return Date.parse(value);
  return Date.parse(value + 'T00:00:00+08:00') + (end ? 86400000 : 0);
}
export function asJob(row, now) {
  const data = row.data;
  const start = boundary(data.startsAt);
  const end = boundary(data.deadline, true);
  let status = 'unknown';
  if (end !== null && now >= end) status = 'closed';
  else if (start !== null && now < start) status = 'upcoming';
  else if (data.longOpen || (start !== null && end !== null)) status = 'open';
  return { id: row.id, ...data, status, importedAt: row.imported_at };
}
export function asApplication(row) {
  return {
    id: row.id, jobId: row.job_id, company: row.company, title: row.title,
    sourceUrl: row.source_url, note: row.note, appliedOn: row.applied_on,
    stage: row.stage, stageOn: row.stage_on, stageRound: row.stage_round ?? null,
    version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
export const applicationFields = '*, applied_on::text AS applied_on, stage_on::text AS stage_on';

const messages = {
  applied: '这次投递已经记下了。你可以晚些再回来更新。',
  rejected: '收到这样的结果可能会让人失落。可以先休息一下，想继续时再回来。',
  offer: '这份 Offer 已经记下了。你可以按自己的节奏考虑接下来的安排。',
  waiting: '这条投递已经记了一段时间。有新消息时，可以回来更新。',
};
export async function care(db, userId, now, candidate) {
  const { rows: [prefs] } = await db.query('SELECT * FROM care_preferences WHERE user_id=$1 FOR UPDATE', [userId]);
  if (prefs.mode !== 'enabled' || (prefs.last_delivery && now - prefs.last_delivery < 86400000)) return null;
  const trigger = await candidate();
  if (!trigger) return null;
  const { applicationId, key, kind } = trigger;
  const id = randomUUID();
  const result = await db.query('INSERT INTO care_deliveries VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, applicationId, key]);
  if (!result.rowCount) return null;
  await db.query('UPDATE care_preferences SET last_delivery=$2 WHERE user_id=$1', [userId, now]);
  return { id, kind, message: messages[kind] };
}
