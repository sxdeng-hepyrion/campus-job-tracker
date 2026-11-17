import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

const database = process.env.TEST_DATABASE_URL;

test('PostgreSQL and HTTP acceptance', async (t) => {
  assert.ok(database, 'Set TEST_DATABASE_URL to an independent PostgreSQL test database');
  const schema = 'campus_test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Client({ connectionString: database });
  await admin.connect();
  const connection = new URL(database);
  connection.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = connection.href;
  await admin.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try {
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await admin.end();
    }
  });
  const { pool } = await import('../server/db.js');
  const { importJobs, seed } = await import('../server/admin.js');
  const { createApp } = await import('../server/index.js');
  let clock = new Date('2030-06-15T23:59:00+08:00');
  const origin = 'http://localhost:5173';
  await pool.query(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  const server = createApp({ clock: () => clock, origin }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  async function request(path, { method = 'GET', cookie, body, key, version } = {}) {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (key) headers['Idempotency-Key'] = key;
    if (version) headers['If-Match'] = '"' + version + '"';
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return {
      status: response.status,
      data: response.status === 204 ? null : await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';')[0],
    };
  }

  async function account(suffix, path = 'register') {
    const response = await request('/api/v1/auth/' + path, {
      method: 'POST', body: { email: suffix + '@example.test', password: 'local-Campus-QA-739' },
    });
    assert.ok(response.cookie, JSON.stringify(response.data));
    return response.cookie;
  }

  const sample = {
    sourceSystem: 'acceptance', sourceId: 'deadline-job', company: '春禾 Tech',
    title: '校招工程师', cities: ['北京', '上海'], industry: '科技',
    cohort: '2030届', sourceName: '验收来源', sourceUrl: 'https://example.org/jobs',
    startsAt: '2030-06-01', deadline: '2030-06-15',
  };
  const jobs = '/api/v1/jobs';
  const applications = '/api/v1/applications';
  await importJobs([sample], { demo: true, now: clock });
  const initial = (await request(jobs)).data.items[0];

  await t.test('AC01–AC03: health, combined filters, midnight and totals', async () => {
    assert.equal((await request('/health')).status, 200);
    const params = new URLSearchParams({ q: '  TECH  ', industries: '科技' });
    params.append('cities', '上海');
    params.append('cities', '广州');
    assert.equal((await request(jobs + '?' + params)).data.total, 1);
    params.set('industries', '金融');
    const { items, total, openCount, facets } = (await request(jobs + '?' + params)).data;
    assert.deepEqual({ items, total, openCount }, { items: [], total: 0, openCount: 1 });
    assert.ok(facets.cities.includes('上海'));
    assert.equal(initial.status, 'open');
    clock = new Date('2030-06-16T00:00:00+08:00');
    assert.equal((await request(jobs)).data.total, 0);
    assert.equal((await request(jobs + '?hideClosed=false')).data.items[0].status, 'closed');
    clock = new Date('2030-06-15T23:59:00+08:00');
  });

  await t.test('AC05–AC06 and AC08: concurrent creation, editing, retries and owner isolation', async () => {
    const a = await account('applicant-a');
    const a2 = await account('applicant-a', 'login');
    const b = await account('applicant-b');
    const created = await Promise.all([a, a2].map((cookie) => request(applications, {
      method: 'POST', cookie, key: randomUUID(), body: { jobId: initial.id, appliedOn: '2030-06-15' },
    })));
    assert.deepEqual(created.map((response) => response.status).sort(), [200, 201]);
    const item = created[0].data.application;
    assert.equal(created[1].data.application.id, item.id);
    assert.equal(created.filter((response) => response.data.care).length, 1);
    const path = applications + '/' + item.id;
    const inputs = [a, a2].map((cookie) => ({
      method: 'PATCH', cookie, key: randomUUID(), body: { version: 1, stage: 'interview' },
    }));
    const edits = await Promise.all(inputs.map((input) => request(path, input)));
    assert.deepEqual(edits.map((response) => response.status).sort(), [200, 409]);
    const accepted = inputs[edits.findIndex((response) => response.status === 200)];
    assert.equal((await request(path, accepted)).data.application.version, 2);
    assert.equal((await request(path, {
      method: 'PATCH', cookie: a, key: randomUUID(), body: { version: 2, stage: 'applied' },
    })).status, 200);
    assert.equal((await request(path, { cookie: a2 })).data.events.length, 3);
    const custom = path + '/timeline';
    const entry = await request(custom, { method: 'POST', cookie: a, body: { day: '2030-06-19', kind: 'action', title: '参加面试' } });
    assert.equal(entry.status, 201);
    assert.equal((await request(custom, { method: 'POST', cookie: a, body: { day: '2030-06-14', kind: 'status', title: '等待 HR 回复' } })).status, 201);
    assert.equal((await request(custom, { method: 'POST', cookie: b, body: { day: '2030-06-19', kind: 'action', title: '面试' } })).status, 404);
    const timeline = (await request(applications + '/timeline', { cookie: a2 })).data.items;
    assert.deepEqual(timeline.map(item => item.day), ['2030-06-14','2030-06-15','2030-06-19']);
    assert.deepEqual((await request(applications + '/timeline', { cookie: b })).data.items, []);
    assert.equal((await request(custom + '/' + entry.data.id, { method: 'DELETE', cookie: a })).status, 204);
    const dated = await request(path, { method: 'PATCH', cookie: a, key: randomUUID(),
      body: { version: 3, stage: 'offer', stageOn: '2030-06-19', appliedOn: '2030-06-10' } });
    assert.equal(dated.data.application.stageOn, '2030-06-19');
    const dates = (await request(applications + '/timeline', { cookie: a })).data.items;
    assert.equal(dates.find(item => item.kind === 'stage').day, '2030-06-19');
    assert.equal((await request(custom, { method: 'POST', cookie: a,
      body: { day: '2030-06-20', kind: 'status', title: '等待面试结果' } })).status, 201);
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      const denied = await request(path, { method, cookie: b, version: 4, key: randomUUID(), body: method === 'PATCH' ? { version: 4, stage: 'offer' } : undefined });
      assert.equal(denied.status, 404);
    }
    await request('/api/v1/auth/logout', { method: 'POST', cookie: a2 });
    assert.equal((await request(applications, { cookie: a2 })).status, 401);
    assert.equal((await request(path, { cookie: a })).status, 200);
    assert.equal((await request(path, { method: 'DELETE', cookie: a, version: 4 })).status, 204);
    assert.equal((await request(path, { cookie: a })).status, 404);
  });

  await t.test('AC07: post-write failure rolls back event and care, same key can retry', async () => {
    const cookie = await account('rollback');
    const payload = { method: 'POST', cookie, key: randomUUID(), body: {
      company: '回滚验收', title: '校招岗位', appliedOn: '2030-06-15',
    } };
    await pool.query(`
      CREATE FUNCTION fail_care_delivery() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN RAISE EXCEPTION 'acceptance rollback'; END;
      $fn$;
      CREATE TRIGGER fail_care_delivery BEFORE INSERT ON care_deliveries
        FOR EACH ROW EXECUTE FUNCTION fail_care_delivery();
    `);
    const counts = () => pool.query(`SELECT
      (SELECT count(*)::int FROM applications) AS applications,
      (SELECT count(*)::int FROM application_events) AS events,
      (SELECT count(*)::int FROM care_deliveries) AS deliveries,
      (SELECT count(*)::int FROM care_preferences WHERE last_delivery IS NOT NULL) AS limits`);
    const before = (await counts()).rows;
    try {
      assert.equal((await request(applications, payload)).status, 503);
      assert.deepEqual((await counts()).rows, before);
    } finally {
      await pool.query('DROP TRIGGER fail_care_delivery ON care_deliveries');
    }
    const success = await request(applications, payload);
    assert.equal(success.status, 201);
    assert.equal(success.data.care.kind, 'applied');
    assert.equal((await request(applications, payload)).data.care, null);
    assert.equal((await request(applications, { cookie })).data.appliedCount, 1);
  });

  await t.test('assessment and interview rounds retain their own effective dates', async () => {
    const cookie = await account('rounds');
    const created = await request(applications, { method: 'POST', cookie, key: randomUUID(),
      body: { company: '轮次验收', title: '研发', appliedOn: '2030-06-01' } });
    const path = applications + '/' + created.data.application.id;
    for (const [index, [stage, stageRound, stageOn]] of [
      ['assessment', 1, '2030-06-02'], ['assessment', 2, '2030-06-03'],
      ['interview', 1, '2030-06-04'], ['interview', 2, '2030-06-05'],
      ['interview', 3, '2030-06-06'], ['offer', null, '2030-06-19'],
    ].entries()) {
      const result = await request(path, { method: 'PATCH', cookie, key: randomUUID(),
        body: { version: index + 1, stage, stageRound, stageOn } });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(result.data.application.stageRound, stageRound);
    }
    const detail = (await request(path, { cookie })).data;
    assert.equal(detail.events.length, 7);
    assert.deepEqual(detail.events.filter(event => event.toStage === 'interview').sort((a,b) => a.stageRound-b.stageRound).map(event => [event.stageRound, event.effectiveOn]),
      [[1, '2030-06-04'], [2, '2030-06-05'], [3, '2030-06-06']]);
  });

  await t.test('history correction, historical entry, deletion, ownership and concurrent edits stay consistent', async () => {
    const cookie = await account('history-editor');
    const outsider = await account('history-outsider');
    const created = await request(applications, { method: 'POST', cookie, key: randomUUID(),
      body: { company: '历史纠错验收', title: '研发岗位', appliedOn: '2030-06-01' } });
    const path = applications + '/' + created.data.application.id;
    let application = created.data.application;
    const detail = () => request(path, { cookie });
    const writeEvent = async (method, suffix, fields) => {
      const options = { method, cookie, key: randomUUID(), body: { version: application.version, ...fields } };
      const result = await request(path + '/events' + suffix, options);
      assert.equal(result.status >= 200 && result.status < 300, true, JSON.stringify(result.data));
      application = result.data.application;
      return { result, options };
    };
    const first = await writeEvent('POST', '', { stage: 'interview', stageOn: '2030-06-10', stageRound: 1 });
    const afterFirst = (await detail()).data;
    assert.equal(afterFirst.events.length, 2);
    const interview = afterFirst.events.find(event => event.toStage === 'interview');
    await writeEvent('POST', '', { stage: 'assessment', stageOn: '2030-06-05', stageRound: 1 });
    assert.equal(application.stage, 'interview', 'historical backfill must not regress the latest date');
    await writeEvent('POST', '', { stage: 'interview', stageOn: '2030-06-10', stageRound: 2 });
    assert.equal(application.stageRound, 2);
    assert.equal(application.stageOn, '2030-06-10');
    const beforeCorrect = (await detail()).data;
    const secondRound = beforeCorrect.events.find(event => event.stageRound === 2);
    await writeEvent('PATCH', '/' + interview.id, { stage: 'interview', stageOn: '2030-06-09', stageRound: 1 });
    assert.equal((await detail()).data.events.length, beforeCorrect.events.length);
    assert.equal(application.stageRound, 2);
    const noOpVersion = application.version;
    await writeEvent('PATCH', '/' + interview.id, { stage: 'interview', stageOn: '2030-06-09', stageRound: 1 });
    assert.equal(application.version, noOpVersion);
    const deletion = await writeEvent('DELETE', '/' + secondRound.id, {});
    assert.equal(application.stageRound, 1);
    assert.equal(application.stageOn, '2030-06-09');
    const repeated = await request(path + '/events/' + secondRound.id, deletion.options);
    assert.equal(repeated.status, deletion.result.status);
    assert.equal(repeated.data.application.version, application.version);
    const baseEvent = (await detail()).data.events.find(event => event.kind === 'created');
    assert.equal((await request(path + '/events/' + baseEvent.id, { method: 'PATCH', cookie, key: randomUUID(),
      body: { version: application.version, stage: 'offer', stageOn: '2030-06-19', stageRound: null } })).status, 422);
    assert.equal((await request(path + '/events/' + baseEvent.id, { method: 'DELETE', cookie, key: randomUUID(),
      body: { version: application.version } })).status, 422);
    assert.equal((await request(path + '/events/' + interview.id, { method: 'PATCH', cookie: outsider, key: randomUUID(),
      body: { version: application.version, stage: 'offer', stageOn: '2030-06-19', stageRound: null } })).status, 404);
    const note = await request(path, { method: 'PATCH', cookie, key: randomUUID(),
      body: { version: application.version, note: '仅修改备注' } });
    assert.equal(note.status, 200);
    application = note.data.application;
    assert.equal((await detail()).data.events.length, 3);
    const invalidDate = await request(path, { method: 'PATCH', cookie, key: randomUUID(),
      body: { version: application.version, appliedOn: '2030-06-08' } });
    assert.equal(invalidDate.status, 422);
    const movedStart = await request(path, { method: 'PATCH', cookie, key: randomUUID(),
      body: { version: application.version, appliedOn: '2030-05-31' } });
    assert.equal(movedStart.status, 200);
    application = movedStart.data.application;
    assert.equal((await detail()).data.events.find(event => event.kind === 'created').effectiveOn, '2030-05-31');
    const events = (await detail()).data.events;
    assert.ok(events.every(event => event.sequence !== undefined));
    const outcomes = await Promise.all([1, 2].map(round => request(path + '/events', {
      method: 'POST', cookie, key: randomUUID(), body: { version: application.version, stage: 'interview', stageOn: '2030-06-11', stageRound: round },
    })));
    assert.deepEqual(outcomes.map(response => response.status).sort(), [201, 409]);
    await request(path + '/events', first.options);
    assert.equal((await detail()).data.events.length, 4, 'replay of an old successful command must not append history');
  });

  await t.test('legacy later-stage creation migrates without losing the status date', async () => {
    const cookie = await account('migration-owner');
    const created = await request(applications, { method: 'POST', cookie, key: randomUUID(),
      body: { company: '旧数据验收', title: '研发', appliedOn: '2030-06-01', stage: 'interview', stageOn: '2030-06-10', stageRound: 2 } });
    const path = applications + '/' + created.data.application.id;
    const old = (await request(path, { cookie })).data.events;
    const originalProgress = old.find(event => event.toStage === 'interview');
    await pool.query("DELETE FROM application_events WHERE application_id=$1 AND kind='created'", [created.data.application.id]);
    await pool.query("UPDATE application_events SET kind='created' WHERE id=$1", [originalProgress.id]);
    await pool.query("DELETE FROM schema_migrations WHERE name='separate-legacy-applied-origin'");
    const migration = await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8');
    await pool.query(migration);
    const migrated = (await request(path, { cookie })).data;
    assert.equal(migrated.events.length, 2);
    assert.equal(migrated.events.find(event => event.kind === 'created').effectiveOn, '2030-06-01');
    assert.equal(migrated.events.find(event => event.id === originalProgress.id).effectiveOn, '2030-06-10');
    const edited = await request(path, { method: 'PATCH', cookie, key: randomUUID(),
      body: { version: migrated.application.version, appliedOn: '2030-06-02' } });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.application.stageOn, '2030-06-10');
    await pool.query(migration);
    assert.equal((await request(path, { cookie })).data.events.length, 2);
  });

  await t.test('AC12: stable source identity and atomic invalid import', async () => {
    const update = { ...sample, title: '更新后的职位' };
    await importJobs([update], { demo: true });
    const current = await request(jobs + '/' + initial.id);
    assert.equal(current.data.title, update.title);
    await assert.rejects(importJobs([
      { ...update, title: '不得部分写入' },
      { ...sample, sourceId: 'invalid', sourceUrl: 'file:///invalid' },
    ]), /第 2 行/);
    assert.equal((await request(jobs + '/' + initial.id)).data.title, update.title);
  });

  await t.test('AC09–AC11: exact care boundary, settings and one-time waiting across sessions', async () => {
    const cookie = await account('care');
    const second = await account('care', 'login');
    const preferences = '/api/v1/care/preferences';
    const enter = (session = cookie) => request('/api/v1/care/waiting-check', { method: 'POST', cookie: session });
    const setting = (mode) => request(preferences, { method: 'PUT', cookie, body: { mode } });
    const record = (appliedOn) => request(applications, {
      method: 'POST', cookie, key: randomUUID(), body: { company: '关怀验收', title: '测试岗位', appliedOn },
    });
    clock = new Date('2030-06-15T08:00:00+08:00');
    const first = await record('2030-06-15');
    assert.equal(first.data.care.kind, 'applied');
    clock = new Date('2030-06-16T07:59:59+08:00');
    const transition = await request(applications + '/' + first.data.application.id, {
      method: 'PATCH', cookie, key: randomUUID(), body: { stage: 'offer', version: 1 },
    });
    assert.equal(transition.data.application.stage, 'offer');
    assert.equal(transition.data.care, null);
    clock = new Date('2030-06-16T08:00:00+08:00');
    assert.equal((await record('2030-06-16')).data.care.kind, 'applied');
    assert.equal((await setting('muted')).data.mode, 'muted');
    assert.equal((await request(preferences, { cookie: second })).data.mode, 'muted');
    assert.equal((await record('2030-06-15')).data.care, null);
    assert.equal((await setting('hidden')).data.mode, 'hidden');
    assert.equal((await enter()).data.care, null);
    await setting('enabled');
    clock = new Date('2030-06-21T00:00:00+08:00');
    assert.equal((await enter()).data.care, null);
    clock = new Date('2030-06-22T00:00:00+08:00');
    const responses = await Promise.all([enter(), enter(second)]);
    assert.deepEqual(responses.map(({ data }) => data.care?.kind).filter(Boolean), ['waiting']);
    assert.equal((await enter()).data.care, null);
  });

  await t.test('the full demo catalog paginates and keeps job IDs across refreshes', async () => {
    const fixtures = seed(clock);
    assert.equal(await importJobs(fixtures, { demo: true, now: clock }), 1208);
    const first = await request(jobs + '?hideClosed=false');
    const second = await request(jobs + '?hideClosed=false&page=2');
    assert.equal(first.data.total, 1209);
    assert.equal(first.data.items.length, 24);
    assert.equal(second.data.items.length, 24);
    assert.equal(new Set([...first.data.items, ...second.data.items].map(({ id }) => id)).size, 48);
    const example = (await request(jobs + '?q=青屿互联')).data.items[0];
    assert.ok(example.demo && example.description);
    await importJobs(seed(new Date(+clock + 86400000)), { demo: true });
    const existing = await request(jobs + '/' + example.id);
    assert.equal(existing.data.id, example.id);
    assert.equal((await request(jobs + '?hideClosed=false')).data.total, 1209);
  });
});
