import express from 'express';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pool } from './db.js';
import { ApiError, invalid, missing } from './domain.js';
import { installAuth } from './auth.js';
import { installJobs } from './jobs.js';
import { installApplications } from './applications.js';

export function createApp({ clock = () => new Date(), origin = process.env.APP_ORIGIN } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.get('/health', async (_req, res) => {
    await pool.query("SELECT 1 FROM users LIMIT 0");
    res.json({ status: 'ok' });
  });
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const actual = req.get('Origin');
    const candidates = [origin ?? req.protocol + '://' + req.get('Host')];
    if (!origin && process.env.NODE_ENV !== 'production') candidates.push('http://localhost:5173', 'http://127.0.0.1:5173');
    if (!actual || !candidates.includes(actual)) throw new ApiError(403, 'ORIGIN_FORBIDDEN', '请求来源无效。');
    next();
  });
  router.use(express.json({ limit: '24kb' }));
  installAuth(router);
  installJobs(router, clock);
  installApplications(router, clock);
  router.use(() => { throw missing(); });
  app.use('/api/v1', router);
  app.use('/api', () => { throw missing(); });
  const dist = resolve('dist');
  app.use(express.static(dist));
  app.get('/{*path}', (_req, res, next) => {
    res.sendFile(resolve(dist, 'index.html'), (error) => { if (error) next(missing()); });
  });
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (['entity.parse.failed', 'entity.too.large'].includes(error.type)) error = invalid('body');
    if (!(error instanceof ApiError)) {
      console.error('Request failed', error.code ?? error.name);
      error = new ApiError(503, 'SERVICE_UNAVAILABLE', '服务暂不可用，请稍后重试。');
    }
    res.status(error.status).json({ error: { code: error.code, message: error.message, fields: error.fields } });
  });
  return app;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  createApp().listen(port, host, () => console.log('Career server listening on ' + host + ':' + port));
}
