import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildMessages, cleanPositionTitle, extractArticle, EXTRACTOR_VERSION, deadlineKindSupportedByText, isoDate, isoTime, isValidLocation, modelConfig,
  normalizeDeadline, normalizeExtraction, parseModelOutput, requestModel,
} from '../server/extraction/extract.js';

const TEST_CONFIG = {
  baseUrl: 'http://model.test/v1', apiKey: 'test-key', model: 'test-model', timeoutMs: 2000,
  maxTokens: 1000, concurrency: 1, minConfidence: 0.6, maxBodyChars: 30000,
};
const ARTICLE = {
  id: 'article-1', url: 'https://example.com/jobs/1', title: '厦门金圆投资集团有限公司2027届管培生招聘',
  body: '厦门金圆投资集团有限公司2027届管培生招聘。招聘岗位：管理培训生6人。报名截止时间为2027年1月10日24:00。工作地点：厦门。',
  content_hash: 'hash-1', published_at: '2026-12-20T02:00:00.000Z',
};

function output(overrides = {}) {
  return {
    is_recruitment: true,
    notice_type: '校园招聘',
    company: { name: '厦门金圆投资集团有限公司', type: '国企', industry: '金融' },
    recruitment_start_date: null,
    deadline: { kind: 'fixed', date: '2027-01-10', time: '24:00', start_date: '2026-12-20', start_time: null, ambiguous: false, text: '报名截止时间为2027年1月10日24:00' },
    locations: ['厦门'],
    work_mode: null,
    positions: [{ title: '管理培训生', headcount: 6, headcount_text: '6人', education: '本科及以上', majors: ['金融学'], salary_text: null, locations: [], deadline: null, requirements: [], evidence: '招聘岗位：管理培训生6人' }],
    graduation_years: ['2027'],
    experience: '应届',
    application: { method: '网上报名', url: 'https://jobs.example.com/apply', email: null },
    requirements: ['2027届毕业生'],
    multi_entity: false,
    evidence: ['厦门金圆投资集团有限公司2027届管培生招聘'],
    confidence: 0.9,
    ...overrides,
  };
}

function fakeFetch(contents, statuses = []) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const index = calls.length - 1;
    const status = statuses[index] ?? 200;
    const content = typeof contents === 'function' ? contents(index, body) : contents[Math.min(index, contents.length - 1)];
    const isMessages = String(url).endsWith('/v1/messages');
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        const text = typeof content === 'string' ? content : JSON.stringify(content);
        return isMessages
          ? { model: 'deepseek-flash', content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text }] }
          : { choices: [{ message: { content: text } }] };
      },
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('configuration reads env values with bounded defaults', () => {
  const noCredentials = modelConfig({ DSH_HOME: join(tmpdir(), 'missing-dsh-home-for-tests') });
  assert.equal(noCredentials.provider, 'dsh-account');
  assert.equal(noCredentials.baseUrl, 'https://api.deepseek.com/anthropic');
  assert.equal(noCredentials.model, 'deepseek-flash');
  assert.equal(noCredentials.authToken, '');
  assert.equal(noCredentials.concurrency, 1);
  assert.equal(noCredentials.minConfidence, 0.6);
  const apiKey = modelConfig({ LLM_API_KEY: 'k', DSH_HOME: join(tmpdir(), 'missing-dsh-home-for-tests') });
  assert.equal(apiKey.provider, 'openai');
  assert.equal(apiKey.baseUrl, 'https://api.deepseek.com');
  assert.equal(apiKey.model, 'deepseek-chat');
  assert.equal(apiKey.apiKey, 'k');
  const custom = modelConfig({ LLM_BASE_URL: 'http://127.0.0.1:9999/v1/', LLM_MODEL: 'm', LLM_API_KEY: 'k', LLM_CONCURRENCY: '99', LLM_MIN_CONFIDENCE: '0.8', LLM_MAX_BODY_CHARS: '5000' });
  assert.equal(custom.baseUrl, 'http://127.0.0.1:9999/v1');
  assert.equal(custom.model, 'm');
  assert.equal(custom.provider, 'openai');
  assert.equal(custom.concurrency, 1);
  assert.equal(custom.thinking, 'disabled');
  assert.equal(custom.minConfidence, 0.8);
  assert.equal(custom.maxBodyChars, 5000);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cred-'));
  try {
    writeFileSync(join(dir, '.credentials.yaml'), "records:\n  deepseek-account-platform/default:\n    kind: grant\n    payload:\n      version: 1\n      token: 'abc123'\n      issuer: https://platform.deepseek.com\nrefs: {}\n", 'utf8');
    const dsh = modelConfig({ DSH_HOME: dir });
    assert.equal(dsh.provider, 'dsh-account');
    assert.equal(dsh.authToken, 'abc123');
    assert.equal(modelConfig({ LLM_DSH_TOKEN: 'direct-token', DSH_HOME: dir }).authToken, 'direct-token');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prompt node carries title, publication date, body and truncates very long bodies', () => {
  const messages = buildMessages(ARTICLE);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /is_recruitment/);
  assert.match(messages[0].content, /positions/);
  assert.match(messages[1].content, /厦门金圆投资集团有限公司2027届管培生招聘/);
  assert.match(messages[1].content, /【发布日期】2026-12-20/);
  assert.match(messages[1].content, /报名截止时间为2027年1月10日24:00/);
  const truncated = buildMessages({ ...ARTICLE, body: '甲'.repeat(2000) }, { maxBodyChars: 1000 });
  assert.match(truncated[1].content, /已截断/);
  assert.ok(truncated[1].content.length < 1400);
});

test('model output parser accepts raw JSON, fenced JSON and prose-wrapped JSON', () => {
  assert.deepEqual(parseModelOutput('{"a":1}'), { a: 1 });
  assert.deepEqual(parseModelOutput('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(parseModelOutput('结果如下：{"a":3} 完毕'), { a: 3 });
  assert.throws(() => parseModelOutput('not json'), error => error.code === 'LLM_JSON_PARSE');
  assert.throws(() => parseModelOutput('[1,2]'), error => error.code === 'LLM_JSON_PARSE');
});

test('dates and times are normalized and impossible values rejected', () => {
  assert.equal(isoDate('2026年12月31日'), '2026-12-31');
  assert.equal(isoDate('2026/2/3'), '2026-02-03');
  assert.equal(isoDate('2026-02-30'), null);
  assert.equal(isoDate('2026-13-01'), null);
  assert.equal(isoDate('12月31日'), null);
  assert.equal(isoTime('9:00'), '09:00:00');
  assert.equal(isoTime('24:00'), '24:00:00');
  assert.equal(isoTime('24:01'), null);
  assert.equal(isoTime('16:00:30'), '16:00:30');
  assert.equal(isoTime('25:00'), null);
});

test('single-position article becomes a ready modelled row', () => {
  const result = normalizeExtraction(ARTICLE, output());
  assert.equal(result.notRecruitment, false);
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.status, 'ready');
  assert.deepEqual(row.review_reasons, []);
  assert.equal(row.extraction_source, 'model');
  assert.equal(row.opportunity_no, 1);
  assert.equal(row.company_name, '厦门金圆投资集团有限公司');
  assert.equal(row.company_type, '国企');
  assert.equal(row.company_industry, '金融');
  assert.equal(row.deadline_kind, 'fixed');
  assert.equal(row.deadline_date, '2027-01-10');
  assert.equal(row.deadline_time, '24:00:00');
  assert.equal(row.recruitment_start_date, '2026-12-20');
  assert.deepEqual(row.locations, ['厦门']);
  assert.equal(row.position_title, '管理培训生');
  assert.equal(row.headcount, 6);
  assert.equal(row.headcount_text, '6人');
  assert.equal(row.education, '本科及以上');
  assert.deepEqual(row.majors, ['金融学']);
  assert.deepEqual(row.graduation_years, ['2027']);
  assert.equal(row.notice_type, '校园招聘');
  assert.equal(row.application_method, '网上报名');
  assert.equal(row.application_url, 'https://jobs.example.com/apply');
  assert.equal(row.confidence, 0.9);
  assert.deepEqual(row.requirements, ['2027届毕业生']);
  assert.ok(row.evidence.includes('company: 厦门金圆投资集团有限公司'));
});

test('multi-position article is split into one row per position', () => {
  const raw = output({
    positions: [
      { title: '专任教师', headcount: 4, headcount_text: '4人', education: '硕士', majors: ['计算机'], salary_text: null, locations: ['湛江'], deadline: null, requirements: ['博士优先'], evidence: '专任教师4人' },
      { title: '辅导员', headcount: 8, headcount_text: '8人', education: '本科及以上', majors: [], salary_text: null, locations: [], deadline: { kind: 'fixed', date: '2027-02-01', time: null, start_date: null, start_time: null, ambiguous: false, text: '辅导员报名截止2027年2月1日' }, requirements: [], evidence: '辅导员8人' },
    ],
  });
  const result = normalizeExtraction(ARTICLE, raw);
  assert.equal(result.rows.length, 2);
  const [teacher, counselor] = result.rows;
  assert.equal(teacher.opportunity_no, 1);
  assert.equal(counselor.opportunity_no, 2);
  assert.equal(teacher.position_title, '专任教师');
  assert.equal(counselor.position_title, '辅导员');
  assert.equal(teacher.headcount, 4);
  assert.equal(counselor.headcount, 8);
  assert.deepEqual(teacher.locations, ['湛江']);
  assert.deepEqual(counselor.locations, ['厦门']);
  assert.equal(teacher.deadline_date, '2027-01-10');
  assert.equal(counselor.deadline_date, '2027-02-01');
  assert.equal(teacher.status, 'ready');
  assert.equal(counselor.status, 'ready');
  for (const row of result.rows) assert.ok(!row.review_reasons.includes('multi_position_unresolved'));
  assert.deepEqual(teacher.requirements, ['博士优先', '2027届毕业生']);
});

test('non-recruitment articles are recorded as not_recruitment without producing rows', () => {
  assert.deepEqual(normalizeExtraction(ARTICLE, { is_recruitment: false }), { notRecruitment: true, rows: [] });
});

test('missing fields produce review reasons and are not guessed', () => {
  const raw = {
    is_recruitment: true, company: { name: null, type: null, industry: null },
    deadline: { kind: 'unknown', date: null, time: null, ambiguous: false, text: null },
    locations: [], positions: [{ title: null, headcount: null, education: null, majors: [] }],
    graduation_years: [], multi_entity: false, confidence: 0.9,
  };
  const row = normalizeExtraction(ARTICLE, raw).rows[0];
  assert.equal(row.status, 'needs_review');
  for (const reason of ['company_name_missing', 'company_type_missing', 'company_industry_missing', 'deadline_missing', 'location_missing']) {
    assert.ok(row.review_reasons.includes(reason), reason);
  }
  assert.equal(row.company_name, null);
  assert.equal(row.company_type, null);
  assert.equal(row.company_industry, null);
  assert.equal(row.deadline_kind, 'unknown');
  assert.deepEqual(row.locations, []);
});

test('company names that are sentence fragments are rejected', () => {
  const raw = output({ company: { name: '北京云智材料大数据研究院作为国家新材料大数据中心', type: '科研院所', industry: '科研服务' } });
  const row = normalizeExtraction(ARTICLE, raw).rows[0];
  assert.equal(row.company_name, null);
  assert.ok(row.review_reasons.includes('company_name_missing'));
  assert.equal(row.status, 'needs_review');
});

test('low confidence and multi-entity notices go to review', () => {
  const low = normalizeExtraction(ARTICLE, output({ confidence: 0.3 })).rows[0];
  assert.equal(low.status, 'needs_review');
  assert.ok(low.review_reasons.includes('low_confidence'));
  assert.equal(low.confidence, 0.3);
  const multi = normalizeExtraction(ARTICLE, output({ multi_entity: true })).rows[0];
  assert.equal(multi.status, 'needs_review');
  assert.ok(multi.review_reasons.includes('multi_entity_notice'));
});

test('deadline kinds are normalized and invalid fixed deadlines fall back to unknown', () => {
  assert.equal(normalizeDeadline({ kind: 'rolling', date: '2027-01-01', text: '长期滚动招聘，报名截止2027年1月1日' }).kind, 'rolling');
  assert.equal(normalizeDeadline({ kind: 'rolling', date: '2027-01-01', text: '长期滚动招聘，报名截止2027年1月1日' }).date, '2027-01-01');
  assert.equal(normalizeDeadline({ kind: 'until_filled', date: '2026-12-31', text: '招满为止，报名截止2026年12月31日' }).date, '2026-12-31');
  assert.equal(normalizeDeadline({ kind: 'unknown', date: '2026-12-31' }).kind, 'fixed');
  assert.equal(normalizeDeadline({ kind: 'long_term', text: '长期招聘' }).date, null);
  assert.equal(normalizeDeadline({ kind: 'until_filled', text: '招满为止' }).kind, 'until_filled');
  assert.equal(normalizeDeadline({ kind: 'long_term', text: '长期招聘' }).kind, 'long_term');
  assert.equal(normalizeDeadline({ kind: 'fixed', date: '明年一月' }).kind, 'unknown');
  const ambiguous = normalizeDeadline({ kind: 'fixed', date: '2027-01-01', ambiguous: true });
  assert.equal(ambiguous.kind, 'unknown');
  assert.equal(ambiguous.date, null);
  assert.equal(ambiguous.ambiguous, true);
});

test('deadline before publication and inverted ranges become review reasons', () => {
  const early = normalizeExtraction(ARTICLE, output({ deadline: { kind: 'fixed', date: '2026-12-01', time: null, ambiguous: false, text: '截止12月1日' } })).rows[0];
  assert.ok(early.review_reasons.includes('deadline_before_published'));
  assert.equal(early.status, 'needs_review');
  const inverted = normalizeExtraction(ARTICLE, output({ deadline: { kind: 'fixed', date: '2027-01-01', time: null, start_date: '2027-02-01', ambiguous: false, text: '2月1日至1月1日' } })).rows[0];
  assert.ok(inverted.review_reasons.includes('date_range_invalid'));
});

test('multi-position rows without a title go to review', () => {
  const raw = output({ positions: [{ title: '教师', headcount: 1 }, { title: null, headcount: 2, education: '博士' }] });
  const [first, second] = normalizeExtraction(ARTICLE, raw).rows;
  assert.equal(first.status, 'ready');
  assert.equal(second.status, 'needs_review');
  assert.ok(second.review_reasons.includes('position_title_missing'));
});

test('model request uses JSON mode and reports transport failures', async () => {
  const fetchImpl = fakeFetch([output()]);
  const content = await requestModel(buildMessages(ARTICLE), TEST_CONFIG, fetchImpl);
  assert.match(content, /is_recruitment/);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'http://model.test/v1/chat/completions');
  assert.equal(fetchImpl.calls[0].body.model, 'test-model');
  assert.equal(fetchImpl.calls[0].headers.authorization, 'Bearer test-key');
  assert.deepEqual(fetchImpl.calls[0].body.response_format, { type: 'json_object' });
  assert.equal(fetchImpl.calls[0].body.temperature, 0);
  await assert.rejects(() => requestModel([], { ...TEST_CONFIG, apiKey: '' }, fetchImpl), error => error.code === 'LLM_CONFIG_MISSING');
  await assert.rejects(() => requestModel([], TEST_CONFIG, fakeFetch(['x'], [500])), error => error.code === 'LLM_HTTP_500');
  await assert.rejects(() => requestModel([], TEST_CONFIG, fakeFetch(['x'], [401])), error => error.code === 'LLM_HTTP_401');
  await assert.rejects(() => requestModel([], TEST_CONFIG, fakeFetch(['   '])), error => error.code === 'LLM_EMPTY');
  await assert.rejects(() => requestModel([], TEST_CONFIG, async () => { throw new TypeError('network down'); }), error => error.code === 'LLM_NETWORK');
  await assert.rejects(() => requestModel([], { ...TEST_CONFIG, timeoutMs: 50 }, (url, init) => new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); })), error => error.code === 'LLM_TIMEOUT');
});

test('extractArticle sends one prompt and rejects invalid JSON output', async () => {
  const good = fakeFetch([output()]);
  const result = await extractArticle(ARTICLE, { config: TEST_CONFIG, fetchImpl: good });
  assert.equal(good.calls.length, 1);
  assert.equal(result.rows[0].status, 'ready');
  const bad = fakeFetch(['这不是 JSON']);
  await assert.rejects(() => extractArticle(ARTICLE, { config: TEST_CONFIG, fetchImpl: bad }), error => error.code === 'LLM_JSON_PARSE');
  assert.equal(bad.calls.length, 1);
  const missingFlag = fakeFetch([{ company: {} }]);
  await assert.rejects(() => extractArticle(ARTICLE, { config: TEST_CONFIG, fetchImpl: missingFlag }), error => error.code === 'LLM_SCHEMA');
  assert.equal(missingFlag.calls.length, 1);
});

test('DSH account mode sends a Messages request with the account token', async () => {
  const config = { provider: 'dsh-account', baseUrl: 'http://model.test/anthropic', authToken: 'dsh-token', clientVersion: '1.2.3', model: 'deepseek-flash', timeoutMs: 2000, maxTokens: 1200 };
  const fetchImpl = fakeFetch([output()]);
  const content = await requestModel(buildMessages(ARTICLE), config, fetchImpl);
  assert.equal(JSON.parse(content).is_recruitment, true);
  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'http://model.test/anthropic/v1/messages');
  assert.equal(call.headers['x-dsh-auth-token'], 'dsh-token');
  assert.equal(call.headers['anthropic-version'], '2023-06-01');
  assert.equal(call.headers['x-client-version'], '1.2.3');
  assert.equal(call.body.model, 'deepseek-flash');
  assert.equal(call.body.max_tokens, 1200);
  assert.equal(typeof call.body.system, 'string');
  assert.match(call.body.system, /招聘公告结构化抽取程序/);
  assert.equal(call.body.messages.length, 1);
  assert.equal(call.body.messages[0].role, 'user');
  assert.match(call.body.messages[0].content, /厦门金圆投资集团有限公司/);
  assert.equal(call.body.response_format, undefined);
  assert.deepEqual(call.body.thinking, { type: 'disabled' });
  await assert.rejects(() => requestModel(buildMessages(ARTICLE), { ...config, authToken: '' }, fetchImpl), error => error.code === 'LLM_CONFIG_MISSING');
});

test('position-level deadline failures do not fall back to the article deadline', () => {
  const rows = normalizeExtraction(ARTICLE, output({
    positions: [
      { title: '专任教师', deadline: { kind: 'fixed', date: '2027-01-01', ambiguous: true, text: '截止1月1日' } },
      { title: '辅导员', deadline: null },
    ],
  })).rows;
  assert.equal(rows[0].status, 'needs_review');
  assert.equal(rows[0].deadline_kind, 'unknown');
  assert.equal(rows[0].deadline_date, null);
  assert.ok(rows[0].review_reasons.includes('deadline_missing'));
  assert.ok(rows[0].review_reasons.includes('deadline_ambiguous'));
  assert.equal(rows[1].status, 'ready');
  assert.equal(rows[1].deadline_date, '2027-01-10');
  const unparseable = normalizeExtraction(ARTICLE, output({ positions: [{ title: '专任教师', deadline: { kind: 'fixed', date: '另行通知', text: '另行通知' } }] })).rows[0];
  assert.equal(unparseable.status, 'needs_review');
  assert.equal(unparseable.deadline_kind, 'unknown');
  assert.ok(unparseable.review_reasons.includes('deadline_missing'));
  const explicitUnknown = normalizeExtraction(ARTICLE, output({ positions: [{ title: '专任教师', deadline: { kind: 'unknown', date: null, ambiguous: false, text: null } }] })).rows[0];
  assert.equal(explicitUnknown.status, 'ready');
  assert.equal(explicitUnknown.deadline_date, '2027-01-10');
});

test('article-level start date participates in range validation and row start', () => {
  const row = normalizeExtraction(ARTICLE, output({ recruitment_start_date: '2027-02-01' })).rows[0];
  assert.equal(row.status, 'needs_review');
  assert.ok(row.review_reasons.includes('date_range_invalid'));
  assert.equal(row.recruitment_start_date, '2027-02-01');
  const positionEarlier = normalizeExtraction(ARTICLE, output({
    recruitment_start_date: '2027-02-01',
    positions: [{ title: '专任教师', deadline: { kind: 'fixed', date: '2027-01-15', text: '截止1月15日' } }],
  })).rows[0];
  assert.ok(positionEarlier.review_reasons.includes('date_range_invalid'));
  const normal = normalizeExtraction(ARTICLE, output({ recruitment_start_date: null })).rows[0];
  assert.equal(normal.recruitment_start_date, '2026-12-20');
  assert.equal(normal.status, 'ready');
});

test('positions must be an array and an empty list needs review', () => {
  assert.throws(() => normalizeExtraction(ARTICLE, output({ positions: { title: '工程师' } })), error => error.code === 'LLM_SCHEMA');
  const row = normalizeExtraction(ARTICLE, output({ positions: [] })).rows[0];
  assert.equal(row.status, 'needs_review');
  assert.ok(row.review_reasons.includes('positions_missing'));
  assert.equal(row.position_title, null);
});

test('position titles strip numbering, headcount parentheses and salary suffixes', () => {
  assert.equal(cleanPositionTitle('（一）专任教师（4人）'), '专任教师');
  assert.equal(cleanPositionTitle('1、研发工程师（年薪30万）'), '研发工程师');
  assert.equal(cleanPositionTitle('管培生 年薪50万'), '管培生');
  assert.equal(cleanPositionTitle('2027届管培生'), '2027届管培生');
  assert.equal(cleanPositionTitle('岗位职责。'), null);
  assert.equal(cleanPositionTitle('   '), null);
});

test('registered companies cannot be typed as social organizations or public institutions', () => {
  const social = normalizeExtraction(ARTICLE, output({ company: { name: '中证中小投资者服务中心有限责任公司', type: '社会组织', industry: '金融' } })).rows[0];
  assert.equal(social.company_type, null);
  assert.ok(social.review_reasons.includes('company_type_missing'));
  const publicUnit = normalizeExtraction(ARTICLE, output({ company: { name: '某某研究院有限责任公司', type: '事业单位', industry: '科研服务' } })).rows[0];
  assert.equal(publicUnit.company_type, null);
  const school = normalizeExtraction(ARTICLE, output({ company: { name: '广州医科大学附属妇女儿童医疗中心', type: '医疗机构', industry: '医疗健康' } })).rows[0];
  assert.equal(school.company_type, '医疗机构');
});

test('location sanitizer drops school stages, levels, exam sites and street addresses', () => {
  for (const bad of ['初中部', '小学部', '幼儿园', '省市', '县乡', '省直机关', '北京市海淀区中关村大街1号', '合肥市考点', '']) assert.equal(isValidLocation(bad), false, bad);
  for (const good of ['全国', '广州', '东莞', '长安', '清远', '广州增城', '香港', '北京']) assert.equal(isValidLocation(good), true, good);
  const row = normalizeExtraction(ARTICLE, output({ locations: ['初中部', '厦门'] })).rows[0];
  assert.deepEqual(row.locations, ['厦门']);
  const dropped = normalizeExtraction(ARTICLE, output({ locations: ['小学部'] })).rows[0];
  assert.deepEqual(dropped.locations, []);
  assert.ok(dropped.review_reasons.includes('location_missing'));
});

test('concrete deadlines must be supported by the quoted deadline text', () => {
  const openEnded = normalizeDeadline({ kind: 'fixed', date: '2026-12-23', text: '全年招聘（自公告发布之日起录满为止）' });
  assert.equal(openEnded.kind, 'long_term');
  assert.equal(openEnded.date, null);
  const relative = normalizeDeadline({ kind: 'fixed', date: '2027-01-16', text: '报名时间为自公告发布之日起30个自然日（公告发布日期2026-12-17）' });
  assert.equal(relative.kind, 'fixed');
  assert.equal(relative.date, '2027-01-16');
  const monthOnly = normalizeDeadline({ kind: 'fixed', date: '2027-01-31', text: '网申 2026 年 12 月 — 2027 年 1 月' });
  assert.equal(monthOnly.kind, 'unknown');
  assert.equal(monthOnly.date, null);
  const explicit = normalizeDeadline({ kind: 'fixed', date: '2027-01-10', text: '报名截止2027年1月10日' });
  assert.equal(explicit.kind, 'fixed');
  assert.equal(explicit.date, '2027-01-10');
  const dotted = normalizeDeadline({ kind: 'fixed', date: '2026-12-31', text: '简章标题：截至2026.12.31' });
  assert.equal(dotted.kind, 'fixed');
  assert.equal(dotted.date, '2026-12-31');
});

test('open-ended deadline kinds need matching wording and multi-city fallback locations need review', () => {
  assert.equal(normalizeDeadline({ kind: 'long_term', text: '现面向社会诚聘各类英才' }).kind, 'unknown');
  assert.equal(normalizeDeadline({ kind: 'long_term', text: '长期招聘各学科教师' }).kind, 'long_term');
  assert.equal(normalizeDeadline({ kind: 'until_filled', text: '全年招聘（自公告发布之日起录满为止）' }).kind, 'until_filled');
  assert.equal(normalizeDeadline({ kind: 'rolling', text: '招满为止' }).kind, 'until_filled');
  assert.equal(normalizeDeadline({ kind: 'rolling', text: '报名随时投递，长期有效' }).kind, 'rolling');
  assert.equal(deadlineKindSupportedByText('rolling', '各环节滚动进行'), false);
  const multiCity = output({
    locations: ['清远', '广州'],
    positions: [{ title: '专任教师' }, { title: '辅导员' }],
  });
  const rows = normalizeExtraction(ARTICLE, multiCity).rows;
  assert.ok(rows.every(row => row.status === 'needs_review'));
  assert.ok(rows.every(row => row.review_reasons.includes('position_location_unresolved')));
  const explicit = output({
    locations: ['清远', '广州'],
    positions: [{ title: '专任教师', locations: ['清远'] }, { title: '国际发展中心主任', locations: ['清远', '广州'] }],
  });
  const explicitRows = normalizeExtraction(ARTICLE, explicit).rows;
  assert.ok(explicitRows.every(row => row.status === 'ready'));
  assert.deepEqual(explicitRows.map(row => row.locations), [['清远'], ['清远', '广州']]);
});
