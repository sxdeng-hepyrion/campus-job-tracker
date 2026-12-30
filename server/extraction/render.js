// Read-only display step of the extraction workflow:
// recruitment_opportunities (PostgreSQL) -> static multidimensional HTML table.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const SOURCE_NAMES = {
  'campus:fudan': '复旦大学',
  'campus:nju': '南京大学',
  'campus:zju': '浙江大学',
  'campus:ruc': '中国人民大学',
  'campus:sjtu': '上海交通大学',
};
const STATUS_LABELS = { ready: 'ready', needs_review: 'needs_review' };
const DEADLINE_KIND_LABELS = { fixed: '固定日期', rolling: '滚动招聘', until_filled: '招满为止', long_term: '长期', unknown: '未识别' };
const EXTRACTION_LABELS = { model: 'LLM', rules: '规则', mixed: '混合', manual: '人工' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const oneLine = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const displaySource = row => SOURCE_NAMES[row.sources?.[0]] ?? row.sources?.[0] ?? '—';
const displayArray = value => Array.isArray(value) && value.length ? value.join('、') : '—';
const articleKey = row => row.article_id ?? (row.article_url + '|' + row.article_title);

export function displayDeadline(row) {
  if (row.deadline_date) {
    const date = String(row.deadline_date);
    const time = row.deadline_time ? ' ' + String(row.deadline_time).slice(0, 5) : '';
    return date + time;
  }
  if (row.deadline_kind === 'until_filled') return '招满为止';
  if (row.deadline_kind === 'long_term') return '长期';
  if (row.deadline_kind === 'rolling') return '滚动招聘';
  return '未识别';
}

function beijingText(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(+date)) return String(value ?? '');
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

function safeLink(url) {
  const text = typeof url === 'string' ? url.trim() : '';
  if (!/^https?:\/\//i.test(text)) return escapeHtml(text || '—');
  return '<a href="' + escapeHtml(text) + '" target="_blank" rel="noreferrer">' + escapeHtml(text) + '</a>';
}

function applicationCell(row) {
  const parts = [];
  if (row.application_method) parts.push('<div>' + escapeHtml(row.application_method) + '</div>');
  if (row.application_url) parts.push('<div class="sub">' + safeLink(row.application_url) + '</div>');
  if (row.application_email) parts.push('<div class="sub">' + escapeHtml(row.application_email) + '</div>');
  return parts.length ? parts.join('') : '—';
}

function detailsCell(row) {
  const items = [];
  if (row.notice_type) items.push('公告类型：' + row.notice_type);
  if (row.work_mode) items.push('工作方式：' + row.work_mode);
  if (row.experience) items.push('经验要求：' + row.experience);
  if (row.deadline_text) items.push('截止依据：' + row.deadline_text);
  if (Array.isArray(row.requirements) && row.requirements.length) items.push('条件/要求：' + row.requirements.join('；'));
  if (Array.isArray(row.evidence) && row.evidence.length) items.push('原文证据：' + row.evidence.join('；'));
  if (row.confidence !== null && row.confidence !== undefined) items.push('置信度：' + row.confidence);
  if (!items.length) return '—';
  return '<details><summary>' + items.length + ' 项</summary><div class="sub">' + items.map(item => '<div>' + escapeHtml(oneLine(item)) + '</div>').join('') + '</div></details>';
}

export function renderOpportunitiesHtml(rows, { generatedAt = new Date() } = {}) {
  const total = rows.length;
  const ready = rows.filter(row => row.status === 'ready').length;
  const needsReview = total - ready;
  const articles = new Set(rows.map(articleKey)).size;
  const splitRows = rows.filter(row => Number(row.opportunity_no) > 1).length;
  const sources = [...new Set(rows.map(displaySource))].sort();
  const types = [...new Set(rows.map(row => row.company_type).filter(Boolean))].sort();
  const industries = [...new Set(rows.map(row => row.company_industry).filter(Boolean))].sort();
  const statuses = [...new Set(rows.map(row => row.status))].sort();
  const option = (value, label = value) => '<option value="' + escapeHtml(value) + '">' + escapeHtml(label) + '</option>';
  const rowsHtml = rows.map(row => {
    const source = displaySource(row);
    const reasons = Array.isArray(row.review_reasons) ? row.review_reasons.join('、') : '';
    const position = row.position_title ? oneLine(row.position_title) : '—';
    const searchText = [
      source, row.article_title, row.company_name, row.company_type, row.company_industry, row.position_title,
      row.notice_type, row.work_mode, row.experience, row.salary_text,
      row.published, row.start_date, row.deadline_date, displayArray(row.locations), row.status, reasons,
      displayArray(row.majors), displayArray(row.graduation_years), row.education, displayArray(row.requirements),
    ].filter(Boolean).join(' ');
    return '<tr data-source="' + escapeHtml(source) + '" data-status="' + escapeHtml(row.status) + '" data-type="' + escapeHtml(row.company_type ?? '') + '" data-industry="' + escapeHtml(row.company_industry ?? '') + '" data-search="' + escapeHtml(searchText) + '">'
      + '<td><span class="source">' + escapeHtml(source) + '</span></td>'
      + '<td class="notice"><a href="' + escapeHtml(row.article_url) + '" target="_blank" rel="noreferrer">' + escapeHtml(oneLine(row.article_title)) + '</a><div class="sub">' + escapeHtml(row.company_name ?? '—') + '</div></td>'
      + '<td class="position">' + escapeHtml(position) + '<div class="sub">岗位 ' + escapeHtml(row.opportunity_no ?? 1) + '</div></td>'
      + '<td>' + escapeHtml(row.company_type ?? '—') + '</td>'
      + '<td>' + escapeHtml(row.company_industry ?? '—') + '</td>'
      + '<td><div>' + escapeHtml(row.published ? '发布 ' + row.published : '—') + '</div><div class="sub">' + escapeHtml(row.start_date ? '开始 ' + row.start_date + (row.start_time ? ' ' + String(row.start_time).slice(0, 5) : '') : '开始 —') + '</div></td>'
      + '<td>' + escapeHtml(displayDeadline(row)) + '<div class="sub">' + escapeHtml(DEADLINE_KIND_LABELS[row.deadline_kind] ?? row.deadline_kind ?? '') + '</div></td>'
      + '<td>' + escapeHtml(displayArray(row.locations)) + '</td>'
      + '<td>' + escapeHtml(row.headcount_text ?? '—') + '</td>'
      + '<td>' + escapeHtml(row.education ?? '—') + '</td>'
      + '<td>' + escapeHtml(displayArray(row.majors)) + '</td>'
      + '<td>' + escapeHtml(displayArray(row.graduation_years)) + '</td>'
      + '<td>' + escapeHtml(row.salary_text ?? '—') + '</td>'
      + '<td>' + applicationCell(row) + '</td>'
      + '<td class="details">' + detailsCell(row) + '</td>'
      + '<td><span class="status ' + escapeHtml(row.status) + '">' + escapeHtml(STATUS_LABELS[row.status] ?? row.status) + '</span>' + (reasons ? '<div class="sub reasons">' + escapeHtml(reasons) + '</div>' : '') + '<div class="sub">' + escapeHtml((EXTRACTION_LABELS[row.extraction_source] ?? row.extraction_source ?? '') + (row.extractor_version ? ' · ' + row.extractor_version : '')) + '</div></td>'
      + '</tr>';
  }).join('');
  const tableHtml = total === 0
    ? '<div class="empty">解析表 recruitment_opportunities 暂无记录。配置模型凭据并运行 <code>npm run extract:run</code> 后，再执行 <code>npm run extract:render</code> 重新生成本页。</div>'
    : `<div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>来源</th>
          <th>公告 / 单位</th>
          <th>岗位</th>
          <th>公司类型</th>
          <th>公司行业</th>
          <th>招聘时间</th>
          <th>截止</th>
          <th>地点</th>
          <th>人数</th>
          <th>学历</th>
          <th>专业</th>
          <th>届别</th>
          <th>薪酬</th>
          <th>申请方式</th>
          <th>条件 / 证据</th>
          <th>状态 / 复核原因</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>招聘信息多维表格</title>
<style>
:root { color-scheme: light; --ink:#172033; --muted:#667085; --line:#e5eaf2; --card:#fff; --bg:#f3f6fb; --blue:#2457d6; --green:#087443; --amber:#a15c00; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }
.page { max-width:1900px; margin:0 auto; padding:28px 28px 40px; }
header { display:flex; justify-content:space-between; gap:24px; align-items:flex-start; margin-bottom:18px; }
h1 { margin:0 0 5px; font-size:28px; letter-spacing:.2px; }
.subtitle { color:var(--muted); font-size:13px; }
.stats { display:flex; gap:10px; flex-wrap:wrap; justify-content:flex-end; }
.stat { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:10px 14px; min-width:100px; }
.stat b { display:block; font-size:21px; line-height:1.1; }
.stat span { color:var(--muted); font-size:12px; }
.filters { display:flex; gap:10px; flex-wrap:wrap; align-items:center; background:var(--card); border:1px solid var(--line); border-radius:14px; padding:12px 14px; margin-bottom:14px; }
input, select { border:1px solid #d9e1ee; border-radius:8px; padding:8px 10px; background:#fff; color:var(--ink); font:inherit; }
input { min-width:300px; }
button { border:0; border-radius:8px; padding:9px 14px; background:var(--blue); color:#fff; cursor:pointer; font:inherit; }
button.ghost { background:#edf2ff; color:var(--blue); }
.spacer { flex:1; }
#count { color:var(--muted); font-size:13px; }
.table-wrap { background:var(--card); border:1px solid var(--line); border-radius:14px; overflow:auto; max-height:700px; box-shadow:0 8px 24px rgba(22,43,77,.06); }
table { border-collapse:collapse; width:100%; min-width:2400px; }
th { position:sticky; top:0; z-index:2; background:#f8faff; text-align:left; color:#42526a; font-weight:600; font-size:12px; padding:11px 12px; border-bottom:1px solid var(--line); white-space:nowrap; }
td { padding:11px 12px; border-bottom:1px solid #eef2f7; vertical-align:top; }
tr:hover td { background:#fafcff; }
tr:last-child td { border-bottom:0; }
.notice { min-width:280px; max-width:400px; }
.position { min-width:140px; max-width:220px; font-weight:600; }
.details { min-width:120px; max-width:260px; }
.details summary { cursor:pointer; color:var(--blue); }
.notice a { color:#173f9e; text-decoration:none; font-weight:600; }
.notice a:hover { text-decoration:underline; }
.sub { color:var(--muted); font-size:12px; margin-top:2px; overflow-wrap:anywhere; font-weight:400; }
.sub a { color:#173f9e; }
.reasons { color:#9a6209; }
.source { display:inline-block; background:#eef4ff; color:#274986; border-radius:999px; padding:2px 8px; font-size:12px; white-space:nowrap; }
.status { display:inline-block; border-radius:999px; padding:2px 8px; font-size:12px; font-weight:600; white-space:nowrap; }
.status.ready { background:#e8f8ef; color:var(--green); }
.status.needs_review { background:#fff4df; color:var(--amber); }
.note { color:var(--muted); font-size:12px; margin-top:14px; line-height:1.8; }
.hide { display:none !important; }
.empty { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:40px; text-align:center; color:var(--muted); }
</style>
</head>
<body>
<div class="page">
  <header>
    <div>
      <h1>招聘信息多维表格</h1>
      <div class="subtitle">采集文章 · LLM 单工作流解析结果 · PostgreSQL <code>recruitment_opportunities</code> · 生成于 ${escapeHtml(beijingText(generatedAt))}（北京时间）</div>
    </div>
    <div class="stats">
      <div class="stat"><b>${total}</b><span>岗位行数</span></div>
      <div class="stat"><b>${articles}</b><span>公告数</span></div>
      <div class="stat"><b>${ready}</b><span>ready</span></div>
      <div class="stat"><b>${needsReview}</b><span>needs_review</span></div>
    </div>
  </header>

  <div class="filters">
    <input id="search" placeholder="搜索单位、公告、岗位、地点、专业、行业、要求……">
    <select id="source"><option value="">全部来源</option>${sources.map(value => option(value)).join('')}</select>
    <select id="status"><option value="">全部状态</option>${statuses.map(value => option(value, STATUS_LABELS[value] ?? value)).join('')}</select>
    <select id="type"><option value="">全部公司类型</option>${types.map(value => option(value)).join('')}</select>
    <select id="industry"><option value="">全部行业</option>${industries.map(value => option(value)).join('')}</select>
    <span class="spacer"></span>
    <span id="count">显示 ${total} / ${total} 行</span>
    <button class="ghost" id="reset" type="button">重置</button>
  </div>

  ${tableHtml}
  <div class="note">数据来自解析阶段写入的 PostgreSQL 表，本页面只读展示。当前 ${total} 行（${articles} 篇公告，其中 ${splitRows} 行是多岗位公告里第 2 个及以后的岗位）：${ready} 条 ready、${needsReview} 条 needs_review。一条公告按模型识别出的岗位逐行展示，同一公告的岗位行使用相同的公告标题和来源；单位、截止、地点等未填单独的岗位字段时沿用文章级信息。ready 表示单位名、类型、行业、截止和地点通过当前校验；缺字段、截止歧义、多主体、岗位缺失或低置信度进入 needs_review，并在“状态 / 复核原因”中列出。needs_review 字段未经人工确认，不应当作可用职位直接发布。</div>
</div>
<script>
const controls = [...document.querySelectorAll('input, select')];
const rows = [...document.querySelectorAll('tbody tr')];
const count = document.getElementById('count');
function applyFilters() {
  const q = document.getElementById('search').value.trim().toLowerCase();
  const source = document.getElementById('source').value;
  const status = document.getElementById('status').value;
  const type = document.getElementById('type').value;
  const industry = document.getElementById('industry').value;
  let shown = 0;
  for (const row of rows) {
    const ok = (!q || row.dataset.search.toLowerCase().includes(q))
      && (!source || row.dataset.source === source)
      && (!status || row.dataset.status === status)
      && (!type || row.dataset.type === type)
      && (!industry || row.dataset.industry === industry);
    row.classList.toggle('hide', !ok);
    if (ok) shown++;
  }
  count.textContent = '显示 ' + shown + ' / ' + rows.length + ' 行';
}
for (const control of controls) control.addEventListener('input', applyFilters);
document.getElementById('reset').addEventListener('click', () => {
  for (const control of controls) control.value = '';
  applyFilters();
});
</script>
</body>
</html>`;
}

export const SELECT_SQL = `SELECT article_id, sources, article_title, article_url, company_name, company_type, company_industry, position_title,
  notice_type, work_mode, experience, salary_text, education, majors, graduation_years, headcount, headcount_text,
  application_method, application_url, application_email, requirements, evidence, confidence,
  to_char(published_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS published,
  recruitment_start_date::text AS start_date, recruitment_start_time::text AS start_time,
  deadline_date::text AS deadline_date, deadline_time::text AS deadline_time, deadline_kind, deadline_text,
  locations, status, review_reasons, opportunity_no, extractor_version, extraction_source
FROM recruitment_opportunities
ORDER BY CASE WHEN status = 'ready' THEN 0 ELSE 1 END, published_at DESC NULLS LAST, article_title, opportunity_no`;

async function main() {
  const args = process.argv.slice(2);
  const outputIndex = args.indexOf('--output');
  const output = outputIndex >= 0 ? args[outputIndex + 1] : 'docs/recruitment-multidim-table.html';
  const connection = process.env.RESULTS_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!connection) throw new Error('缺少 DATABASE_URL 或 RESULTS_DATABASE_URL');
  if (!output) throw new Error('--output 需要文件路径');
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: connection });
  await client.connect();
  try {
    const { rows } = await client.query(SELECT_SQL);
    const html = renderOpportunitiesHtml(rows);
    await writeFile(output, html, 'utf8');
    const ready = rows.filter(row => row.status === 'ready').length;
    console.log('wrote ' + output + ' rows=' + rows.length + ' ready=' + ready + ' needsReview=' + (rows.length - ready));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
