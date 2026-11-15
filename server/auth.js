import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ApiError, invalid } from './domain.js';
import { pool, transaction } from './db.js';

const derive = promisify(scrypt);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const lifetime = 7 * 86400000;
const cookieName = 'career_session';
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' };
const attempts = new Map();
let nextSweep = 0;
export const unauthorized = () => new ApiError(401, 'UNAUTHENTICATED', '请先登录。');

function rateLimit(req) {
  const now = Date.now();
  if (now >= nextSweep) {
    for (const [key, bucket] of attempts) if (bucket.until <= now) attempts.delete(key);
    nextSweep = now + 60000;
  }
  const key = req.ip;
  let bucket = attempts.get(key);
  if (!bucket || bucket.until <= now) {
    bucket = { count: 0, until: now + 60000 };
    attempts.set(key, bucket);
  }
  if (++bucket.count > 20) throw new ApiError(429, 'RATE_LIMITED', '尝试次数过多，请稍后再试。');
}

function credentials(body) {
  const email = typeof body?.email === 'string' && body.email.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('email');
  const { password } = body;
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw invalid('password');
  return { email, password };
}

function tokenFrom(req) {
  const item = req.headers.cookie?.split(';').map((pair) => pair.trim()).find((pair) => pair.startsWith(cookieName + '='));
  const token = item?.slice(cookieName.length + 1);
  return token && /^[0-9a-f]{64}$/.test(token) ? token : null;
}

export async function requireUser(req, res, next) {
  const token = tokenFrom(req);
  if (!token) throw unauthorized();
  const { rows: [user] } = await pool.query(
    'SELECT u.id,u.email FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now()', [digest(token)]);
  if (!user) throw unauthorized();
  req.user = user;
  next();
}

async function openSession(db, req, user) {
  const old = tokenFrom(req);
  if (old) await db.query('DELETE FROM sessions WHERE token_hash=$1', [digest(old)]);
  const token = randomBytes(32).toString('hex');
  await db.query('INSERT INTO sessions VALUES ($1,$2,$3)', [digest(token), user.id, new Date(Date.now() + lifetime)]);
  return token;
}

export function installAuth(router) {
  router.get('/auth/me', requireUser, (req, res) => res.json(req.user));
  router.post('/auth/register', async (req, res) => {
    rateLimit(req);
    const { email, password } = credentials(req.body);
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, 64);
    const user = { id: randomUUID(), email };
    const token = await transaction(async (db) => {
      const result = await db.query('INSERT INTO users VALUES ($1,$2,$3) ON CONFLICT(email) DO NOTHING',
        [user.id, email, salt + ':' + key.toString('hex')]);
      if (!result.rowCount) throw invalid('email');
      await db.query('INSERT INTO care_preferences(user_id) VALUES ($1)', [user.id]);
      return openSession(db, req, user);
    });
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: lifetime }).status(201).json(user);
  });
  router.post('/auth/login', async (req, res) => {
    rateLimit(req);
    const { email, password } = credentials(req.body);
    const { rows: [record] } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    const [salt, stored] = (record?.password_hash ?? '0'.repeat(32) + ':' + '0'.repeat(128)).split(':');
    const key = await derive(password, salt, 64);
    if (!timingSafeEqual(key, Buffer.from(stored, 'hex')) || !record) {
      throw new ApiError(401, 'UNAUTHENTICATED', '邮箱或密码有误。');
    }
    const user = { id: record.id, email: record.email };
    const token = await transaction((db) => openSession(db, req, user));
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: lifetime }).json(user);
  });
  router.post('/auth/logout', async (req, res) => {
    const token = tokenFrom(req);
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash=$1', [digest(token)]);
    res.clearCookie(cookieName, cookieOptions).status(204).end();
  });
}
