// Single-workflow recruitment extraction backed by one LLM call per article.
// Fixed node order: select -> model -> validate -> persist. No agent loop, no tools, no sub-agents.
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hash } from '../collection/parse.js';

export const EXTRACTOR_VERSION = 'llm-v7';
export const COMPANY_TYPES = ['民办高校', '高校', '中小学', '医疗机构', '科研院所', '政府机关', '事业单位', '国企', '民企', '外企', '合资', '社会组织', '企业'];
export const INDUSTRIES = ['教育', '医疗健康', '金融', '公共部门', '科研服务', '交通物流', '信息技术', '能源', '矿业与冶金', '建筑与工程', '制造业', '文化传媒'];
export const NOTICE_TYPES = ['校园招聘', '社会招聘', '实习', '招聘公告'];
export const DEADLINE_KINDS = ['fixed', 'rolling', 'until_filled', 'long_term', 'unknown'];
export const DEFAULT_MIN_CONFIDENCE = 0.6;

/* ------------------------------------------------------------------ */
/* Node 1: configuration                                               */
/* ------------------------------------------------------------------ */
/**
 * Read the signed-in DeepSeek account token from the local DSH credential store.
 * The token is only held in memory and sent to the DeepSeek Messages endpoint;
 * it is never logged or written to the database.
 */
export function readDshAccountToken(env = process.env) {
  const explicit = String(env.LLM_DSH_TOKEN || '').trim();
  if (explicit) return explicit;
  const home = env.DSH_HOME || join(homedir(), '.dsh');
  const file = env.LLM_DSH_CREDENTIALS_FILE || join(home, '.credentials.yaml');
  let lines;
  try { lines = readFileSync(file, 'utf8').split(/\r?\n/); } catch { return ''; }
  const start = lines.findIndex(line => line.trim().startsWith('deepseek-account-platform/default:'));
  if (start < 0) return '';
  for (let i = start + 1; i < Math.min(lines.length, start + 12); i++) {
    const match = /^\s+token:\s*(.+?)\s*$/.exec(lines[i]);
    if (match) return match[1].trim().replace(/^['"]|['"]$/g, '');
  }
  return '';
}

export function modelConfig(env = process.env) {
  const int = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const float = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };
  const apiKey = String(env.LLM_API_KEY || '').trim();
  const explicitProvider = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  const provider = explicitProvider || (apiKey ? 'openai' : 'dsh-account');
  const dsh = provider === 'dsh-account';
  const authToken = dsh ? readDshAccountToken(env) : String(env.LLM_DSH_TOKEN || '').trim();
  return {
    provider,
    baseUrl: String(env.LLM_BASE_URL || (dsh ? 'https://api.deepseek.com/anthropic' : 'https://api.deepseek.com')).replace(/\/+$/, ''),
    apiKey,
    authToken,
    clientVersion: String(env.LLM_CLIENT_VERSION || '0.4.0-rc.1'),
    model: String(env.LLM_MODEL || (dsh ? 'deepseek-flash' : 'deepseek-chat')).trim(),
    timeoutMs: int(env.LLM_TIMEOUT_MS, 120000, 1000, 600000),
    maxTokens: int(env.LLM_MAX_TOKENS, 12000, 256, 32768),
    thinking: String(env.LLM_THINKING || 'disabled').trim().toLowerCase(),
    concurrency: int(env.LLM_CONCURRENCY, 1, 1, 8),
    minConfidence: float(env.LLM_MIN_CONFIDENCE, DEFAULT_MIN_CONFIDENCE, 0, 1),
    maxBodyChars: int(env.LLM_MAX_BODY_CHARS, 30000, 1000, 200000),
  };
}

/* ------------------------------------------------------------------ */
/* Node 2: model call (OpenAI-compatible chat completions, JSON mode)  */
/* ------------------------------------------------------------------ */
export async function requestModel(messages, config, fetchImpl = globalThis.fetch) {
  const provider = config.provider ?? (config.apiKey ? 'openai' : 'dsh-account');
  const dsh = provider === 'dsh-account';
  if (!['openai', 'dsh-account'].includes(provider)) {
    const error = new Error('不支持的 LLM_PROVIDER：' + provider + '（可用 openai、dsh-account）');
    error.code = 'LLM_CONFIG_MISSING';
    throw error;
  }
  if (dsh && !config.authToken) {
    const error = new Error('找不到 DSH 登录令牌：请先在当前 DSH 登录 DeepSeek 账号，或设置 LLM_DSH_TOKEN，或改用 LLM_API_KEY');
    error.code = 'LLM_CONFIG_MISSING';
    throw error;
  }
  if (!dsh && !config.apiKey) {
    const error = new Error('LLM_API_KEY 未配置：请在 .env 中设置 LLM_API_KEY（OpenAI 兼容接口）');
    error.code = 'LLM_CONFIG_MISSING';
    throw error;
  }
  const baseUrl = String(config.baseUrl || (dsh ? 'https://api.deepseek.com/anthropic' : 'https://api.deepseek.com')).replace(/\/+$/, '');
  const systemText = (messages ?? []).filter(message => message.role === 'system').map(message => message.content).join('\n');
  const chatMessages = (messages ?? []).filter(message => message.role !== 'system').map(message => ({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.content }));
  const url = dsh ? baseUrl + '/v1/messages' : baseUrl + '/chat/completions';
  const headers = dsh
    ? {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-client-platform': 'web',
      'x-client-version': config.clientVersion || '0.4.0-rc.1',
      'x-dsh-auth-token': config.authToken,
      'user-agent': 'dsh-extraction-workflow',
    }
    : { 'content-type': 'application/json', authorization: 'Bearer ' + config.apiKey };
  const requestBody = dsh
    ? { model: config.model || 'deepseek-flash', max_tokens: config.maxTokens ?? 12000, system: systemText, messages: chatMessages }
    : { model: config.model, messages, temperature: 0, max_tokens: config.maxTokens ?? 12000, response_format: { type: 'json_object' } };
  if (dsh && config.thinking !== 'enabled') requestBody.thinking = { type: 'disabled' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 120000);
  try {
    let response;
    try {
      response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(requestBody), signal: controller.signal });
    } catch (cause) {
      const error = new Error(cause?.name === 'AbortError' ? '模型请求超时' : '模型请求失败');
      error.code = cause?.name === 'AbortError' ? 'LLM_TIMEOUT' : 'LLM_NETWORK';
      throw error;
    }
    if (!response.ok) {
      const error = new Error('模型接口返回 HTTP ' + response.status);
      error.code = 'LLM_HTTP_' + response.status;
      throw error;
    }
    let payload;
    try { payload = await response.json(); } catch {
      const error = new Error('模型接口响应不是 JSON');
      error.code = 'LLM_BAD_RESPONSE';
      throw error;
    }
    const content = dsh
      ? (typeof payload?.content === 'string'
        ? payload.content
        : Array.isArray(payload?.content)
          ? payload.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
          : null)
      : payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      const error = new Error('模型返回空内容');
      error.code = 'LLM_EMPTY';
      throw error;
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Node 3: prompt                                                      */
/* ------------------------------------------------------------------ */
const SYSTEM_PROMPT = `你是招聘公告结构化抽取程序。输入是一篇已采集文章的标题和正文（原始网页的 HTML 已转为纯文本，表格可能被压平成空格分隔的文本）。你只输出一个 JSON 对象（合法 json），不输出 Markdown、解释或多余文字。

先判断文章是否为岗位招聘公告（is_recruitment）。宣讲会、恳谈会、招聘会、双选会、邀请函等活动通知，如果正文只有时间、地点、议程或活动介绍，没有具体岗位、任职要求、薪酬、报名或投递方式，填 false；如果正文实际是完整招聘简章（列出具体岗位、任职要求、薪酬、简历投递方式等），即使标题带宣讲会、招聘会、恳谈会、邀请函字样，也必须填 true 并按招聘公告抽取。面试/笔试/成绩/准考证通知、拟录用公示、活动回顾、表彰决定、参访总结、手续通知等不是招聘公告，填 false。标题含招聘、诚聘、诚邀、招录、招收、校招、选聘等字样并指向具体岗位或人员（如“诚聘中学各学科教师”“招聘辅导员”“2027校招”），或正文明确是招聘公告、招聘启事时，即使来源正文不完整（只有单位简介、没有列出岗位职责、人数或截止时间），也必须填 true，把缺失字段填 null 或 []，不要因为正文不完整而填 false。

输出结构：
{
  "is_recruitment": true,
  "notice_type": "校园招聘|社会招聘|实习|招聘公告",
  "company": { "name": "单位规范全称或null", "type": "见字典或null", "industry": "见字典或null" },
  "recruitment_start_date": "YYYY-MM-DD|null",
  "deadline": { "kind": "fixed|rolling|until_filled|long_term|unknown", "date": "YYYY-MM-DD|null", "time": "HH:MM|null", "start_date": "YYYY-MM-DD|null", "start_time": "HH:MM|null", "ambiguous": false, "text": "支持该截止的原文片段或不大于120字" },
  "locations": ["工作地点"],
  "work_mode": "远程|混合|null",
  "positions": [ { "title": "岗位名或null", "headcount": 整数或null, "headcount_text": "原文人数表述或null", "education": "学历要求或null", "majors": ["专业"], "salary_text": "薪酬片段或null", "locations": ["仅当该岗位工作地与文章级不同时填写"], "deadline": "仅当该岗位截止与文章级不同时填写，结构同文章级deadline，否则null", "requirements": ["该岗位特有条件"], "evidence": "该岗位的原文片段或不大于120字" } ],
  "graduation_years": ["2027"],
  "experience": "应届或年限要求摘要|null",
  "application": { "method": "网上报名|邮箱报名|现场报名|null", "url": "http(s)链接|null", "email": "邮箱|null" },
  "requirements": ["文章级通用条件"],
  "multi_entity": false,
  "evidence": ["支持单位名、截止、公告类型的原文片段"],
  "confidence": 0.0
}

字段规则：
1. 所有字段必须有原文依据；找不到就填 null（数组填 []），禁止猜测、补全、编造。
2. company.name 取招聘单位的规范全称，不带宣传语、长句、描述性片段、年份、引号中的计划名。无法确定填 null。
   - 选调、选优生、统一招录等由组织部门统一组织、却按类别分配到不同独立用人单位（如教育类去市属高校/中学、医疗类去市属医院、国企类去市属国企）的公告：company.name 填 null、multi_entity=true，不要用市委组织部/人社局等组织部门充当各岗位的用人单位。
   company.type 只能取：${COMPANY_TYPES.join('、')}。只有单位性质有明确依据时才填，依据不足填 null。
   - 幼儿园、小学、初中、高中、一贯制基础教育学校（含“十五年一贯制学校”）一律归为“中小学”，即使是民办；民办高校只用于专科、本科及以上层次的民办高等院校。
   - “事业单位”只在原文明确是事业单位、直属事业单位或事业单位编制时填写；有限责任公司、股份有限公司、集团及子公司按企业/国企/民企等归类，不要因为“公益机构”“中心”“研究院”字样就填事业单位。
   - “社会组织”只用于社会团体、基金会、社会服务机构等；原文登记为有限责任公司、股份有限公司的，即使描述为“公益机构”，也填企业/国企/民企或 null，不得填社会组织。
   - “国企”只在原文明确写国有企业、央企、国资控股、由某国资委/财政部门出资等时填写；“某公司的子公司”本身不构成国企依据，依据不足填 null。
   company.industry 只能取：${INDUSTRIES.join('、')}。依据不足填 null。
3. deadline 只认报名、申请、投递、网申、简历接收的截止。日期区间取结束日期作为截止，开始日期放 recruitment_start_date 或 deadline.start_date。
   - 排除成立日、注册资本、数据统计截止（如“截至2025年底”）、笔试面试体检准考证成绩查询资格复审时间、学历学位取得期限、年龄计算日期、活动时间和落款日期。
   - 没有年份的月日按发布日期所在年份；若早于发布日期则顺延一年。
   - 只要原文给出明确的报名截止日期或时间（包括在“招满即止/滚动招聘”语境下同时给出的日期，例如“本次招聘截止时间为12月31日”“报名时间：即日起至2026年12月31日或招满即止”“未招满的岗位报名有效期截至2026年12月31日”“报名有效期从2026年7月7日至2026年11月30日”），必须填 kind=fixed、date=该日期，并在 text 保留原文；不能因为出现“招满即止/滚动/长期”就把日期置空或改成其他类型。
   - 只有原文完全没有给出报名截止日期时，才按措辞选择类型：明确写“招满为止/招满即止/额满即止”用 until_filled；“长期有效/长期招聘/常年/全年招聘/长期接收”用 long_term；“报名/网申/投递明确写滚动招聘/随时报名”用 rolling。只写“自发布公告即日起开始报名/即日起报名”而没有任何结束日期时，kind=unknown、date=null，不要填 long_term 或 rolling。
   - 原文只给到月份或季度而没有具体日期的截止区间（如“网申 2026年12月—2027年1月”）不能推成月末或季末日期：kind=unknown、date=null，把原文区间写入 text，并降低 confidence。
   - “各环节/招聘流程于某段时间滚动进行”是流程安排，不是报名截止或报名滚动；报名截止不明时按 unknown 处理。
   - time 仅在原文给出具体时刻时填写；24:00 可原样填写。
   - 存在两个及以上互不相同且无法归属到岗位的报名截止时，ambiguous=true，kind=unknown、date=null。
   - 若不同岗位截止不同，为对应岗位填写 position.deadline；无法确定统一截止时文章级 deadline 的 kind=unknown。
4. locations 只取实际工作地点（城市/省份，可含“全国”）。禁止把以下内容当作工作地点：招聘对象学校、宣讲会/招聘会/活动地点、笔试面试考点或通信地址、学段或学部分部（幼儿园、小学部、初中部、高中部）、职位层级或单位层级（省市、县乡、省直机关、市直单位、县直单位）。原文给出“工作地点：东莞长安”这类内容时写城市/区县（如“东莞”“长安”），不要写学段；岗位表有单独“工作地点”列时必须逐行读取并把该行地点填到对应岗位的 position.locations，不要把某一行的地点推广到所有岗位，也不要把文章级地点当作所有岗位地点。“招聘范围：全国”“面向全国招聘”“全国招聘”是招聘对象范围，不是工作地点，不能据此填“全国”；只有原文明确写工作地点为全国时才填“全国”。原文给详细门牌地址时（如“海珠区阅江中路382号”）只提取所在城市或行政区（如“广州”），不填完整街道门牌。某条要求把子岗位定向到某院区或城市时，只给该子岗位填该地点。无法确定填 []。
5. positions：公告中每一个可区分的招聘岗位一个对象，包括被压平表格中的每一行岗位。只招一个岗位时也输出一个对象。
   - 正文以列表或表格列出两个及以上不同岗位时，必须逐行拆出所有岗位，禁止只输出一个岗位对象，禁止把公告总人数或合计人数填进单个岗位的 headcount；同一公告的多个岗位名不能合并到一个 title。
   - 只有“高层次人才”“英才”“工作人员”等笼统称谓且没有具体岗位名时，仍然输出岗位对象，title 填 null，并尽量填写已知人数、学历等。
   - title 去掉序号、编号、人数、年薪宣传和括号中的人数，保留完整岗位名。
   - headcount 仅在原文明确给出该岗位人数时填整数；不能确定填 null。headcount_text 保留原文人数表述。
   - 不相加不同岗位人数；公告的总计/合计人数不要填进某个岗位的 headcount，可以只放在 headcount_text 或 requirements。
   - 同一行分列多个子岗位并分别给出人数或地点时（如“中医妇科医生1人；针灸推拿医生1人，定向增城院区”），拆成多个岗位对象，并把定向地点只给对应子岗位。
   - 岗位名保留专科、科室、院区、方向等限定词（如原文“耳鼻喉科（增城院区）医生”不要只写“医生”）。
   - education 概括该岗位学历要求（如“本科或研究生均可”“博士”），无则 null。majors 填专业要求数组，无则 []。
   - 多岗位公告无法逐条确定字段时，仍要列出每个岗位名，不确定的字段填 null/[]，禁止把多个岗位名合并成一个 title。
6. graduation_years 填公告面向的毕业届别年份数组（如 ["2027"]），没有填 []。
7. application.url 只填原文出现的报名/投递链接；没有填 null。method 只能取给定值之一或 null。
8. multi_entity：公告同时为多个独立单位招聘（各自招聘、多个主体）时填 true，否则 false。
9. evidence 摘录支持关键字段的原文片段，每条不超过 120 字。
10. confidence 取 0 到 1，表示整条记录可靠程度；正文缺失关键信息，或某字段靠推断/常识补齐而不是原文直接写明时，confidence 必须低于 0.6。

只输出一个合法的 json 对象。找不到的信息一律 null 或 []，不要用“无”“暂无”“未知”等字符串代替 null。`;

export function formatPublishedDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(+date)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(date);
}

export function buildMessages(article, { maxBodyChars = 30000 } = {}) {
  const title = String(article.title ?? '').trim();
  const rawBody = String(article.body ?? '').replace(/\r\n/g, '\n').trim();
  const body = rawBody.length > maxBodyChars ? rawBody.slice(0, maxBodyChars) + '\n[正文过长，已截断]' : rawBody;
  const published = formatPublishedDate(article.published_at);
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: ['【文章标题】' + title, '【发布日期】' + (published ?? '未知'), '【来源链接】' + (article.url ?? ''), '【正文】', body].join('\n') },
  ];
}

/* ------------------------------------------------------------------ */
/* Node 4: deterministic validation and normalization                  */
/* ------------------------------------------------------------------ */
export class ExtractionOutputError extends Error {
  constructor(code, message) { super(message); this.name = 'ExtractionOutputError'; this.code = code; }
}

const DEADLINE_KIND_SET = new Set(DEADLINE_KINDS);
export function parseModelOutput(content) {
  if (typeof content !== 'string' || !content.trim()) throw new ExtractionOutputError('LLM_JSON_PARSE', '模型返回空内容');
  let text = content.trim().replace(/^\uFEFF/, '');
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1].trim();
  const candidates = [text];
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch { /* try next candidate */ }
  }
  throw new ExtractionOutputError('LLM_JSON_PARSE', '模型输出不是合法 JSON 对象');
}

const textValue = (value, max = 200) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
const textList = (value, { maxItems = 40, maxLength = 300 } = {}) => {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const text = textValue(item, maxLength);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
};
const NON_LOCATION = /^(?:幼儿园|学前班|学前部|小学|小学部|初中|初中部|高中|高中部|中学部|国际部|实验部|双语部|省市|县乡|省直|市直|县直|省直机关|省直单位|市直单位|县直单位|机关|各部门|各单位|若干)$/;
export function isValidLocation(value) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  if (text === '全国') return true;
  if (NON_LOCATION.test(text)) return false;
  if (/(?:小学|初中|高中|幼儿|学前|国际|实验|双语|中学).*(?:部|园|校区|院区)$/.test(text)) return false;
  if (/(?:考点|考试地点|笔试地点|面试地点|宣讲地点|活动地点|通讯地址|通信地址)/.test(text)) return false;
  if (/(?:路|街|大道|巷|弄)\s*\d+\s*号/.test(text)) return false;
  if (text.length > 24) return false;
  return true;
}
const oneOf = (value, allowed) => (typeof value === 'string' && allowed.includes(value.trim()) ? value.trim() : null);

export function isoDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]); const month = Number(m[2]); const day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return m[1] + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}

export function isoTime(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const hour = Number(m[1]); const minute = Number(m[2]); const second = Number(m[3] ?? 0);
  if (hour === 24 && minute === 0 && second === 0) return '24:00:00';
  if (hour > 23 || minute > 59 || second > 59) return null;
  return String(hour).padStart(2, '0') + ':' + m[2] + ':' + String(second).padStart(2, '0');
}

const RELATIVE_DEADLINE = /(?:自|从)?(?:本)?(?:公告|信息)?发布之日?起\s*\d+\s*个?(?:自然|工作)?日|发布之日起\s*\d+\s*个?(?:自然|工作)?(?:日|天)|报名之日起\s*\d+|即日起\s*\d+\s*个?(?:自然|工作)?日/;
export function deadlineTextSupportsDate(date, text) {
  if (!text) return true;
  if (RELATIVE_DEADLINE.test(text)) return true;
  const [year, month, day] = date.split('-').map(Number);
  const compact = String(text).replace(/\s+/g, '');
  const mm = String(month); const dd = String(day);
  const pad = value => String(value).padStart(2, '0');
  const patterns = [
    mm + '月' + dd + '日', pad(month) + '月' + pad(day) + '日',
    mm + '.' + dd, pad(month) + '.' + pad(day),
    mm + '/' + dd, mm + '-' + dd, date,
    year + '年' + month + '月' + day + '日', year + '年' + pad(month) + '月' + pad(day) + '日',
    year + '.' + mm + '.' + dd, year + '/' + mm + '/' + dd,
  ];
  return patterns.some(pattern => compact.includes(pattern));
}
const OPEN_KIND_PATTERNS = {
  long_term: /长期有效|长期招聘|长期接收|常年招聘|常年接收|常年|全年招聘|全年均可|全年接收/,
  until_filled: /招满|录满|额满|满员/,
  rolling: /滚动招聘|滚动报名|随时报名|随时投递|长期滚动/,
};
export function deadlineKindSupportedByText(kind, text) {
  const pattern = OPEN_KIND_PATTERNS[kind];
  return Boolean(pattern && typeof text === 'string' && pattern.test(text));
}

export function inferOpenDeadlineKind(text) {
  if (/全年招聘|全年均可|长期有效|长期招聘|长期接收|常年招聘|常年接收/.test(text)) return 'long_term';
  if (/招满|录满|额满|满员即止/.test(text)) return 'until_filled';
  if (/滚动招聘|随时报名|随时投递|长期滚动/.test(text)) return 'rolling';
  return 'unknown';
}

export function normalizeDeadline(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  let kind = DEADLINE_KIND_SET.has(source.kind) ? source.kind : 'unknown';
  let date = isoDate(source.date);
  let time = isoTime(source.time);
  const startDate = isoDate(source.start_date);
  const startTime = isoTime(source.start_time);
  const ambiguous = source.ambiguous === true;
  const text = textValue(source.text, 200);
  if (kind === 'unknown' && date) kind = 'fixed';
  if (kind === 'fixed' && !date) kind = 'unknown';
  if (kind !== 'fixed' && !date) time = null;
  if (ambiguous) { kind = 'unknown'; date = null; time = null; }
  // A concrete date must be supported by the quoted text; otherwise trust the wording (招满/长期/滚动) instead of a fabricated or derived date.
  if (date && text && !deadlineTextSupportsDate(date, text)) {
    kind = inferOpenDeadlineKind(text);
    date = null;
    time = null;
  }
  if (['long_term', 'until_filled', 'rolling'].includes(kind) && !deadlineKindSupportedByText(kind, text)) {
    kind = inferOpenDeadlineKind(text);
    if (kind === 'unknown') { date = null; time = null; }
  }
  return { kind, date, time, startDate, startTime, ambiguous, text };
}

export function cleanPositionTitle(value) {
  let title = textValue(value, 120);
  if (!title) return null;
  if (/[。；！？\n]/.test(title)) return null;
  title = title.replace(/^[（(]?[一二三四五六七八九十\d]+[）)、.．]\s*/, '');
  title = title.replace(/\s*[（(][^（）()]{0,30}(?:名|人|个|招|年薪|薪)[^（）()]{0,30}[）)]\s*$/, '');
  title = title.replace(/\s*(?:年薪|薪资|薪酬)?\s*\d+(?:\.\d+)?\s*(?:[-~—–至]\s*\d+(?:\.\d+)?\s*)?[wW万千kK]\s*(?:元)?\s*$/, '');
  title = title.replace(/[\s,，、;；]+$/, '').trim();
  return title.slice(0, 120) || null;
}

function normalizePosition(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const title = cleanPositionTitle(raw.title);
  let headcount = null;
  const hc = typeof raw.headcount === 'number' ? raw.headcount : (typeof raw.headcount === 'string' && /^\d+$/.test(raw.headcount.trim()) ? Number(raw.headcount) : null);
  if (Number.isInteger(hc) && hc >= 0 && hc <= 100000) headcount = hc;
  let deadline = null;
  let deadlineSpecified = false;
  if (raw.deadline && typeof raw.deadline === 'object' && !Array.isArray(raw.deadline)) {
    const rawKind = typeof raw.deadline.kind === 'string' ? raw.deadline.kind.trim() : null;
    const attempted = (rawKind !== null && rawKind !== '' && rawKind !== 'unknown') || raw.deadline.date != null || raw.deadline.ambiguous === true;
    if (attempted) {
      deadline = normalizeDeadline(raw.deadline);
      deadlineSpecified = true;
    }
  }
  return {
    title,
    headcount,
    headcount_text: textValue(raw.headcount_text, 80) ?? (headcount == null ? null : String(headcount)),
    education: textValue(raw.education, 120),
    majors: textList(raw.majors, { maxItems: 50, maxLength: 120 }),
    salary_text: textValue(raw.salary_text, 200),
    locations: textList(raw.locations, { maxItems: 50, maxLength: 60 }).filter(isValidLocation),
    deadline,
    deadlineSpecified,
    requirements: textList(raw.requirements, { maxItems: 50, maxLength: 200 }),
    evidence: textValue(raw.evidence, 300),
  };
}

function applicationUrl(value) {
  const text = textValue(value, 2000);
  if (!text) return null;
  try { const url = new URL(text); return url.protocol === 'http:' || url.protocol === 'https:' ? text : null; } catch { return null; }
}
function applicationEmail(value) {
  const text = textValue(value, 200);
  return text && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : null;
}

export function normalizeExtraction(article, raw, { minConfidence = DEFAULT_MIN_CONFIDENCE } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ExtractionOutputError('LLM_SCHEMA', '模型输出不是 JSON 对象');
  if (typeof raw.is_recruitment !== 'boolean') throw new ExtractionOutputError('LLM_SCHEMA', '模型输出缺少 is_recruitment 布尔值');
  if (!raw.is_recruitment) return { notRecruitment: true, rows: [] };

  const companyRaw = raw.company && typeof raw.company === 'object' ? raw.company : {};
  let companyName = textValue(companyRaw.name, 80);
  if (companyName) {
    companyName = companyName.replace(/^关于/, '').replace(/^[【\[]+|[】\]]+$/g, '').trim() || null;
  }
  const NAME_POLLUTION = /作为|加入|旗下|隶属|简称|成立于|是一家|现为|面向|承担|依托|位于|地处|包括|及其|以及|我们|本公司|贵校|我校|[，,、：:；;！？!?]/;
  if (companyName && (NAME_POLLUTION.test(companyName) || /[。]/.test(companyName) || companyName.length > 60)) companyName = null;
  let companyType = oneOf(companyRaw.type, COMPANY_TYPES);
  // A registered company (有限责任公司/股份有限公司/有限公司) is never a 社会组织 or 事业单位.
  if (companyType && ['社会组织', '事业单位'].includes(companyType) && companyName && /有限责任公司|股份有限公司|有限公司$/.test(companyName)) companyType = null;
  const companyIndustry = oneOf(companyRaw.industry, INDUSTRIES);
  const noticeType = oneOf(raw.notice_type, NOTICE_TYPES) ?? '招聘公告';
  const deadline = normalizeDeadline(raw.deadline);
  const locations = textList(raw.locations, { maxItems: 50, maxLength: 60 }).filter(isValidLocation);
  const workMode = oneOf(raw.work_mode, ['远程', '混合']);
  const multiEntity = raw.multi_entity === true;
  const applicationRaw = raw.application && typeof raw.application === 'object' ? raw.application : {};
  const method = oneOf(applicationRaw.method, ['网上报名', '邮箱报名', '现场报名']);
  const url = applicationUrl(applicationRaw.url);
  const email = applicationEmail(applicationRaw.email);
  const years = Array.isArray(raw.graduation_years)
    ? [...new Set(raw.graduation_years.map(String).filter(y => /^20\d{2}$/.test(y)))]
    : [];
  const articleRequirements = textList(raw.requirements, { maxItems: 50, maxLength: 200 });
  const articleEvidence = textList(raw.evidence, { maxItems: 20, maxLength: 300 });
  const confidenceRaw = Number(raw.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0.5;
  if (!Array.isArray(raw.positions)) throw new ExtractionOutputError('LLM_SCHEMA', '模型输出缺少 positions 数组');
  const positions = raw.positions.map(normalizePosition).filter(Boolean).slice(0, 200);
  const planned = positions.length ? positions : [null];
  const articleStartDate = isoDate(raw.recruitment_start_date) ?? deadline.startDate;
  const published = article.published_at ? new Date(article.published_at) : null;

  const baseReasons = [];
  if (!positions.length) baseReasons.push('positions_missing');
  if (!companyName) baseReasons.push('company_name_missing');
  if (!companyType) baseReasons.push('company_type_missing');
  if (!companyIndustry) baseReasons.push('company_industry_missing');
  if (multiEntity) baseReasons.push('multi_entity_notice');
  if (confidence < minConfidence) baseReasons.push('low_confidence');

  const rows = planned.map((position, index) => {
    const rowDeadline = position?.deadlineSpecified ? position.deadline : deadline;
    const rowStartDate = position?.deadlineSpecified ? (position.deadline.startDate ?? articleStartDate) : articleStartDate;
    const rowLocations = position?.locations?.length ? position.locations : locations;
    const reasons = [...baseReasons];
    if (rowDeadline.kind === 'unknown') reasons.push('deadline_missing');
    if (rowDeadline.ambiguous) reasons.push('deadline_ambiguous');
    if (rowDeadline.date && published && !Number.isNaN(+published)) {
      const endTime = rowDeadline.time?.startsWith('24:') ? '23:59:59' : (rowDeadline.time ?? '23:59:59');
      const deadlineEnd = new Date(rowDeadline.date + 'T' + endTime + '+08:00');
      if (!Number.isNaN(+deadlineEnd) && +deadlineEnd < +published) reasons.push('deadline_before_published');
    }
    if (rowStartDate && rowDeadline.date && rowStartDate > rowDeadline.date) reasons.push('date_range_invalid');
    if (!rowLocations.length) reasons.push('location_missing');
    if (planned.length > 1 && position && !position.locations.length && locations.length > 1) reasons.push('position_location_unresolved');
    if (!position?.title) reasons.push('position_title_missing');
    const status = reasons.length ? 'needs_review' : 'ready';
    const evidence = [...new Set([
      rowDeadline.text,
      companyName ? 'company: ' + companyName : null,
      position?.evidence ?? null,
      ...articleEvidence,
    ].filter(Boolean))].slice(0, 20);
    return {
      opportunity_no: index + 1,
      notice_type: noticeType,
      company_name: companyName,
      company_type: companyType,
      company_industry: companyIndustry,
      recruitment_start_date: rowStartDate,
      recruitment_start_time: rowDeadline.startTime,
      deadline_date: rowDeadline.date,
      deadline_time: rowDeadline.time,
      deadline_kind: rowDeadline.kind,
      deadline_text: rowDeadline.text,
      locations: rowLocations,
      work_mode: workMode,
      position_title: position?.title ?? null,
      headcount_text: position?.headcount_text ?? null,
      headcount: position?.headcount ?? null,
      education: position?.education ?? null,
      majors: position?.majors ?? [],
      graduation_years: years,
      experience: textValue(raw.experience, 120),
      salary_text: position?.salary_text ?? null,
      application_method: method,
      application_url: url,
      application_email: email,
      requirements: [...new Set([...(position?.requirements ?? []), ...articleRequirements])].slice(0, 50),
      evidence,
      extraction_source: 'model',
      confidence: Math.round(confidence * 1000) / 1000,
      status,
      review_reasons: reasons,
    };
  });
  return { notRecruitment: false, rows };
}

/* ------------------------------------------------------------------ */
/* Node 5: extract (one model call, then validate)                     */
/* ------------------------------------------------------------------ */
export async function extractArticle(article, { config = modelConfig(), fetchImpl, minConfidence } = {}) {
  const content = await requestModel(buildMessages(article, { maxBodyChars: config?.maxBodyChars ?? 30000 }), config, fetchImpl);
  const raw = parseModelOutput(content);
  return normalizeExtraction(article, raw, { minConfidence: minConfidence ?? config?.minConfidence ?? DEFAULT_MIN_CONFIDENCE });
}

/* ------------------------------------------------------------------ */
/* Node 6: persist (PostgreSQL, transactional per article)             */
/* ------------------------------------------------------------------ */
const OPPORTUNITY_COLUMNS = [
  'id', 'article_id', 'content_hash', 'extractor_version', 'opportunity_no',
  'sources', 'article_url', 'article_title', 'published_at', 'notice_type',
  'company_name', 'company_type', 'company_industry',
  'recruitment_start_date', 'recruitment_start_time', 'deadline_date', 'deadline_time', 'deadline_kind', 'deadline_text',
  'locations', 'work_mode', 'position_title', 'headcount_text', 'headcount', 'education', 'majors', 'graduation_years',
  'experience', 'salary_text', 'application_method', 'application_url', 'application_email', 'requirements',
  'evidence', 'extraction_source', 'confidence', 'status', 'review_reasons',
];
const OPPORTUNITY_UPDATES = OPPORTUNITY_COLUMNS
  .filter(column => !['id', 'article_id', 'content_hash', 'extractor_version', 'opportunity_no'].includes(column))
  .map(column => column + '=EXCLUDED.' + column)
  .concat('updated_at=now()');
const OPPORTUNITY_SQL = 'INSERT INTO recruitment_opportunities (' + OPPORTUNITY_COLUMNS.join(',') + ') VALUES (' +
  OPPORTUNITY_COLUMNS.map((_, index) => '$' + (index + 1)).join(',') + ') ON CONFLICT (article_id,content_hash,extractor_version,opportunity_no) DO UPDATE SET ' +
  OPPORTUNITY_UPDATES.join(',') + ' RETURNING opportunity_no';

async function saveOpportunity(client, { article, extractorVersion, sources }, row) {
  const values = {
    id: hash([article.id, article.content_hash, extractorVersion, row.opportunity_no].join('|')),
    article_id: article.id,
    content_hash: article.content_hash,
    extractor_version: extractorVersion,
    opportunity_no: row.opportunity_no,
    sources: sources ?? [],
    article_url: article.url,
    article_title: article.title,
    published_at: article.published_at ?? null,
    ...row,
  };
  await client.query(OPPORTUNITY_SQL, OPPORTUNITY_COLUMNS.map(column => values[column] ?? null));
}

async function upsertJob(client, { article, extractorVersion, jobId, status, error = null }) {
  await client.query(`INSERT INTO recruitment_extraction_jobs
      (id,article_id,content_hash,extractor_version,status,error,started_at,finished_at)
    VALUES ($1,$2,$3,$4,$5,$6,now(),now())
    ON CONFLICT (article_id,content_hash,extractor_version)
    DO UPDATE SET status=EXCLUDED.status,error=EXCLUDED.error,finished_at=now()`,
  [jobId, article.id, article.content_hash, extractorVersion, status, error]);
}

export async function runExtraction(pool, options = {}) {
  const extractorVersion = options.extractorVersion ?? EXTRACTOR_VERSION;
  const baseConfig = modelConfig();
  const override = options.config ?? {};
  const config = { ...baseConfig, ...override };
  if (!override.provider) {
    if (override.authToken) config.provider = 'dsh-account';
    else if (override.apiKey) config.provider = 'openai';
    else config.provider = baseConfig.provider;
  }
  const fetchImpl = options.fetchImpl;
  const concurrency = options.concurrency ?? config.concurrency;
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(schema);
  if (!['openai', 'dsh-account'].includes(config.provider)) {
    const error = new Error('不支持的 LLM_PROVIDER：' + config.provider);
    error.code = 'LLM_CONFIG_MISSING';
    throw error;
  }
  if (config.provider === 'openai' && !config.apiKey) {
    const error = new Error('LLM_API_KEY 未配置：请在 .env 中设置 LLM_API_KEY（OpenAI 兼容接口），或登录 DSH 使用账号模型');
    error.code = 'LLM_CONFIG_MISSING';
    throw error;
  }
  if (config.provider === 'dsh-account' && !config.authToken) {
    const error = new Error('找不到 DSH 登录令牌：请先登录当前 DSH 的 DeepSeek 账号，或设置 LLM_API_KEY / LLM_DSH_TOKEN');
    error.code = 'LLM_CONFIG_MISSING';
    throw error;
  }
  const LOCK_KEY = 'recruitment_extraction';
  const lockClient = await pool.connect();
  let locked = false;
  try {
  const { rows: lockRows } = await lockClient.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK_KEY]);
  if (!lockRows[0]?.ok) {
    const error = new Error('已有抽取任务在运行，本次未启动（同一数据库只允许一个抽取进程）');
    error.code = 'EXTRACTION_ALREADY_RUNNING';
    throw error;
  }
  locked = true;
  await pool.query('DELETE FROM recruitment_opportunities o USING collection_articles a WHERE o.article_id = a.id AND a.duplicate_of IS NOT NULL');
  await pool.query("UPDATE recruitment_extraction_jobs j SET status='superseded', error='ARTICLE_DUPLICATE', finished_at=now() FROM collection_articles a WHERE j.article_id = a.id AND a.duplicate_of IS NOT NULL AND j.status IN ('ready','needs_review','not_recruitment')");
  const { rows: allArticles } = await pool.query(`SELECT a.id,a.url,a.title,a.body,a.content_hash,a.published_at,
      a.duplicate_of,
      COALESCE(ARRAY(SELECT DISTINCT e.source FROM collection_evidence e WHERE e.article_id=a.id ORDER BY e.source), '{}') AS sources
    FROM collection_articles a
    WHERE a.duplicate_of IS NULL
    ORDER BY a.published_at DESC NULLS LAST, a.id`);
  const { rows: processed } = await pool.query(
    'SELECT article_id,content_hash,status FROM recruitment_extraction_jobs WHERE extractor_version=$1',
    [extractorVersion],
  );
  const done = new Set(processed.filter(row => ['ready', 'needs_review', 'not_recruitment'].includes(row.status)).map(row => row.article_id + '|' + row.content_hash));
  const todo = allArticles.filter(article => !done.has(article.id + '|' + article.content_hash));
  const summary = {
    extractorVersion, scanned: allArticles.length, alreadyProcessed: allArticles.length - todo.length,
    processed: 0, notRecruitment: 0, opportunities: 0, ready: 0, needsReview: 0, failed: 0,
  };
  let cursor = 0;

  async function processArticle(article) {
    const jobId = hash([article.id, article.content_hash, extractorVersion].join('|'));
    const job = { article, extractorVersion, jobId };
    await upsertJob(pool, { ...job, status: 'running' });
    let result;
    try {
      result = await extractArticle(article, { config, fetchImpl, minConfidence: config.minConfidence });
    } catch (error) {
      summary.failed++;
      const code = String(error?.code ?? error?.message ?? 'EXTRACTION_FAILED').slice(0, 200);
      await upsertJob(pool, { ...job, status: 'failed', error: code }).catch(() => {});
      options.onProgress?.({ article, stage: 'failed', error: code, summary });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (result.notRecruitment) {
        await client.query('DELETE FROM recruitment_opportunities WHERE article_id=$1', [article.id]);
        await client.query("UPDATE recruitment_extraction_jobs SET status='superseded', error=$2, finished_at=now() WHERE article_id=$1 AND NOT (content_hash=$3 AND extractor_version=$4) AND status IN ('ready','needs_review','not_recruitment')",
          [article.id, 'SUPERSEDED_BY:' + extractorVersion, article.content_hash, extractorVersion]);
        await upsertJob(client, { ...job, status: 'not_recruitment' });
        await client.query('COMMIT');
        summary.notRecruitment++;
        options.onProgress?.({ article, stage: 'not_recruitment', summary });
        return;
      }
      const rows = result.rows;
      await client.query('DELETE FROM recruitment_opportunities WHERE article_id=$1 AND content_hash=$2 AND extractor_version=$3 AND opportunity_no > $4',
        [article.id, article.content_hash, extractorVersion, rows.length]);
      for (const row of rows) await saveOpportunity(client, { article, extractorVersion, sources: article.sources }, row);
      await client.query('DELETE FROM recruitment_opportunities WHERE article_id=$1 AND (content_hash<>$2 OR extractor_version<>$3)',
        [article.id, article.content_hash, extractorVersion]);
      await client.query("UPDATE recruitment_extraction_jobs SET status='superseded', error=$4, finished_at=now() WHERE article_id=$1 AND (content_hash<>$2 OR extractor_version<>$3) AND status IN ('ready','needs_review','not_recruitment')",
        [article.id, article.content_hash, extractorVersion, 'SUPERSEDED_BY:' + extractorVersion]);
      const readyRows = rows.filter(row => row.status === 'ready').length;
      await upsertJob(client, { ...job, status: readyRows > 0 ? 'ready' : 'needs_review' });
      await client.query('COMMIT');
      summary.processed++;
      summary.opportunities += rows.length;
      summary.ready += readyRows;
      summary.needsReview += rows.length - readyRows;
      options.onProgress?.({ article, stage: 'done', rows: rows.length, summary });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      summary.failed++;
      const code = String(error?.code ?? error?.message ?? 'PERSIST_FAILED').slice(0, 200);
      await upsertJob(pool, { ...job, status: 'failed', error: code }).catch(() => {});
      options.onProgress?.({ article, stage: 'failed', error: code, summary });
    } finally {
      client.release();
    }
  }

  async function worker() {
    for (;;) {
      const index = cursor++;
      if (index >= todo.length) return;
      await processArticle(todo[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length || 1)) }, () => worker()));
  return summary;
  } finally {
    if (locked) await lockClient.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => {});
    lockClient.release();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { pool } = await import('../db.js');
  try {
    const total = (await pool.query('SELECT count(*)::int AS n FROM collection_articles WHERE duplicate_of IS NULL').catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n;
    const summary = await runExtraction(pool, {
      onProgress: ({ article, stage, error, summary: s }) => {
        const finished = s.processed + s.notRecruitment + s.failed;
        process.stderr.write('[' + finished + '/' + total + '] ' + stage + ' ' + String(article.title ?? '').slice(0, 50) + (error ? ' ' + error : '') + '\n');
      },
    });
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failed > 0) process.exitCode = 2;
  } catch (error) {
    console.error((error.code ? error.code + ': ' : '') + error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
