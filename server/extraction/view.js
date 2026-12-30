import { writeFile } from 'node:fs/promises';
import pg from 'pg';

const connection = process.env.RESULTS_DATABASE_URL
  ?? 'postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo';
const client = new pg.Client({ connectionString: connection });
await client.connect();

const sourceNames = {
  'campus:fudan': '复旦大学',
  'campus:nju': '南京大学',
  'campus:zju': '浙江大学',
  'campus:ruc': '中国人民大学',
  'campus:sjtu': '上海交通大学',
};
const statusLabels = { ready: 'ready', needs_review: 'needs_review' };
const deadlineKindLabels = { fixed: '固定日期', rolling: '滚动招聘', until_filled: '招满为止', long_term: '长期', unknown: '未识别' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const oneLine = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const displaySource = row => sourceNames[row.source] ?? row.source ?? '—';
const displayArray = value => Array.isArray(value) && value.length ? value.join('、') : '—';
const displayDeadline = row => row.deadline_kind === 'until_filled'
  ? '招满为止'
  : row.deadline_kind === 'long_term'
    ? '长期'
    : row.deadline_kind === 'rolling'
      ? '滚动招聘'
      : row.deadline_date
        ? `${row.deadline_date}${row.deadline_time ? ' ' + String(row.deadline_time).slice(0, 5) : ''}`
        : '未识别';

const { rows } = await client.query(`
  SELECT sources[1] AS source, article_title, article_url, company_name, company_type, company_industry,
         to_char(published_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS published,
         recruitment_start_date::text AS start_date,
         deadline_date::text AS deadline_date, deadline_time::text AS deadline_time,
         deadline_kind, locations, headcount_text, education, status, review_reasons,
         opportunity_no, extraction_source
  FROM recruitment_opportunities
  ORDER BY CASE WHEN status = 'ready' THEN 0 ELSE 1 END,
           published_at DESC NULLS LAST, source, article_title, opportunity_no
`);
await client.end();

const total = rows.length;
const ready = rows.filter(row => row.status === 'ready').length;
const needsReview = total - ready;
const sources = [...new Set(rows.map(row => displaySource(row)))].sort();
const types = [...new Set(rows.map(row => row.company_type).filter(Boolean))].sort();
const industries = [...new Set(rows.map(row => row.company_industry).filter(Boolean))].sort();
const statuses = [...new Set(rows.map(row => row.status))].sort();

const option = (value, label = value) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
const rowsHtml = rows.map(row => {
  const source = displaySource(row);
  const reasons = Array.isArray(row.review_reasons) ? row.review_reasons.join('、') : '';
  const searchText = [
    source, row.article_title, row.company_name, row.company_type, row.company_industry,
    row.published, row.start_date, row.deadline_date, displayArray(row.locations), row.status, reasons,
  ].filter(Boolean).join(' ');
  return `<tr data-source="${escapeHtml(source)}" data-status="${escapeHtml(row.status)}" data-type="${escapeHtml(row.company_type ?? '')}" data-industry="${escapeHtml(row.company_industry ?? '')}" data-search="${escapeHtml(searchText)}">
    <td><span class="source">${escapeHtml(source)}</span></td>
    <td class="notice"><a href="${escapeHtml(row.article_url)}" target="_blank" rel="noreferrer">${escapeHtml(oneLine(row.article_title))}</a><div class="sub">${escapeHtml(row.company_name ?? '—')}</div></td>
    <td>${escapeHtml(row.company_type ?? '—')}</td>
    <td>${escapeHtml(row.company_industry ?? '—')}</td>
    <td><div>${escapeHtml(row.published ? `发布 ${row.published}` : '—')}</div><div class="sub">${escapeHtml(row.start_date ? `开始 ${row.start_date}` : '开始 —')}</div></td>
    <td>${escapeHtml(displayDeadline(row))}<div class="sub">${escapeHtml(deadlineKindLabels[row.deadline_kind] ?? row.deadline_kind ?? '')}</div></td>
    <td>${escapeHtml(displayArray(row.locations))}</td>
    <td>${escapeHtml(row.headcount_text ?? '—')}</td>
    <td>${escapeHtml(row.education ?? '—')}</td>
    <td><span class="status ${escapeHtml(row.status)}">${escapeHtml(statusLabels[row.status] ?? row.status)}</span>${reasons ? `<div class="sub reasons">${escapeHtml(reasons)}</div>` : ''}</td>
  </tr>`;
}).join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>招聘信息多维表格</title>
<style>
:root { color-scheme: light; --ink:#172033; --muted:#667085; --line:#e5eaf2; --card:#fff; --bg:#f3f6fb; --blue:#2457d6; --green:#087443; --amber:#a15c00; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }
.page { max-width:1680px; margin:0 auto; padding:28px 28px 40px; }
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
.table-wrap { background:var(--card); border:1px solid var(--line); border-radius:14px; overflow:auto; max-height:660px; box-shadow:0 8px 24px rgba(22,43,77,.06); }
table { border-collapse:collapse; width:100%; min-width:1500px; }
th { position:sticky; top:0; z-index:2; background:#f8faff; text-align:left; color:#42526a; font-weight:600; font-size:12px; padding:11px 12px; border-bottom:1px solid var(--line); white-space:nowrap; }
td { padding:11px 12px; border-bottom:1px solid #eef2f7; vertical-align:top; }
tr:hover td { background:#fafcff; }
tr:last-child td { border-bottom:0; }
.notice { min-width:310px; max-width:430px; }
.notice a { color:#173f9e; text-decoration:none; font-weight:600; }
.notice a:hover { text-decoration:underline; }
.sub { color:var(--muted); font-size:12px; margin-top:2px; overflow-wrap:anywhere; }
.reasons { color:#9a6209; }
.source { display:inline-block; background:#eef4ff; color:#274986; border-radius:999px; padding:2px 8px; font-size:12px; white-space:nowrap; }
.status { display:inline-block; border-radius:999px; padding:2px 8px; font-size:12px; font-weight:600; white-space:nowrap; }
.status.ready { background:#e8f8ef; color:var(--green); }
.status.needs_review { background:#fff4df; color:var(--amber); }
.note { color:var(--muted); font-size:12px; margin-top:14px; }
.hide { display:none !important; }
</style>
</head>
<body>
<div class="page">
  <header>
    <div>
      <h1>招聘信息多维表格</h1>
      <div class="subtitle">真实五校采集数据 · 规则解析结果 · PostgreSQL <code>recruitment_opportunities</code></div>
    </div>
    <div class="stats">
      <div class="stat"><b>${total}</b><span>解析行数</span></div>
      <div class="stat"><b>${ready}</b><span>ready</span></div>
      <div class="stat"><b>${needsReview}</b><span>needs_review</span></div>
    </div>
  </header>

  <div class="filters">
    <input id="search" placeholder="搜索单位、公告、地点、行业……">
    <select id="source"><option value="">全部来源</option>${sources.map(value => option(value)).join('')}</select>
    <select id="status"><option value="">全部状态</option>${statuses.map(value => option(value, statusLabels[value] ?? value)).join('')}</select>
    <select id="type"><option value="">全部公司类型</option>${types.map(value => option(value)).join('')}</select>
    <select id="industry"><option value="">全部行业</option>${industries.map(value => option(value)).join('')}</select>
    <span class="spacer"></span>
    <span id="count">显示 ${total} / ${total} 行</span>
    <button class="ghost" id="reset" type="button">重置</button>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>来源</th>
          <th>公告 / 单位</th>
          <th>公司类型</th>
          <th>公司行业</th>
          <th>招聘时间</th>
          <th>截止</th>
          <th>地点</th>
          <th>人数</th>
          <th>学历</th>
          <th>状态 / 复核原因</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
  <div class="note">数据来自解析阶段写入的 PostgreSQL 表；本页面只做展示。独立复核代理检查了 34 条 ready 和 30 条 needs_review 抽样，23 条 ready 存在明显或疑似错误，已降级为 needs_review。当前规则原型按文章生成一条机会记录，尚未实现多岗位自动拆行。</div>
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

await writeFile('docs/recruitment-multidim-table.html', html, 'utf8');
console.log(`wrote docs/recruitment-multidim-table.html rows=${total} ready=${ready} needsReview=${needsReview}`);
