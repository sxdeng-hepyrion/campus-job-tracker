import React, { useEffect, useRef, useState } from 'react';
import { byId, request, stages, stageLabel, today, useResource } from './api.js';

const label = entry => entry.kind === 'action' ? entry.title : entry.kind === 'status' ? '自定义 · ' + entry.title : entry.kind === 'applied' ? '实际投递' : stageLabel(entry.stage, entry.stageRound);
const priority = { offer: 0, interview: 1, assessment: 2, applied: 3, custom: 4, action: 5, rejected: 6, withdrawn: 7 };
function group(entry) {
  if (entry.kind === 'status') return 'custom';
  if (entry.stage) return entry.stage;
  if (entry.kind === 'applied') return 'applied';
  const title = entry.title?.toLowerCase() ?? '';
  if (/未通过|拒绝/.test(title)) return 'rejected';
  if (/撤回/.test(title)) return 'withdrawn';
  if (/offer|录用/.test(title)) return 'offer';
  if (/面试/.test(title)) return 'interview';
  if (/笔试|测评/.test(title)) return 'assessment';
  return entry.kind === 'action' ? 'action' : 'custom';
}
const dayLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'UTC', month: 'numeric', day: 'numeric', weekday: 'short',
});

export function ProgressCalendar({ applications, revision, open }) {
  const [changes, setChanges] = useState(0);
  const data = useResource('/applications/timeline', revision + ':' + changes);
  const [form, setForm] = useState(false);
  const [history, setHistory] = useState(false);
  const [kind, setKind] = useState('action');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const scroll = useRef(null);
  const todayColumn = useRef(null);
  const items = data.data?.items ?? [];
  const currentDay = data.data?.today ?? today();
  const days = new Map([[currentDay, []]]);
  const latest = new Map();
  for (const item of items) {
    if (!days.has(item.day)) days.set(item.day, []);
    if (item.kind === 'status') {
      const previous = latest.get(item.applicationId);
      if (!previous || item.createdAt > previous.createdAt) latest.set(item.applicationId, item);
    }
  }
  for (const item of items) {
    if (history || item.kind !== 'status' || latest.get(item.applicationId) === item) days.get(item.day).push(item);
  }
  for (const [day, entries] of days) if (!entries.length && day !== currentDay) days.delete(day);
  const ordered = [...days].sort(([a], [b]) => a.localeCompare(b));
  function goToday() {
    if (scroll.current && todayColumn.current) {
      scroll.current.scrollLeft = todayColumn.current.offsetLeft;
    }
  }
  useEffect(() => {
    if (data.data) {
      goToday();
    }
  }, [data.data]);

  async function mutate(path, options) {
    setPending(true);
    setError('');
    try {
      await request(path, options);
      setChanges(value => value + 1);
      setForm(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const { application, ...body } = Object.fromEntries(new FormData(event.currentTarget));
    if (pending) return;
    void mutate('/applications/' + byId(application) + '/timeline', { method: 'POST', body });
  }

  return <section className="panel progress-calendar" aria-labelledby="calendar-title">
    <div className="calendar-heading">
      <div><h2 id="calendar-title">求职时间线</h2><p>按最新状态的实际日期定位各岗位，同时显示日期安排。</p></div>
      <div className="actions"><button type="button" onClick={goToday}>回到今天</button>
        {applications?.length > 0 && <button type="button" aria-expanded={form}
          onClick={() => { setError(''); setForm(value => !value); }}>{form ? '取消添加' : '添加状态或动作'}</button>}</div>
    </div>
    {form && <form className="calendar-form" onSubmit={submit}>
      <label>关联投递<select name="application" required>{applications?.map(item =>
        <option key={item.id} value={item.id}>{item.company} · {item.title}</option>)}</select></label>
      <label>类型<select name="kind" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="action">日期动作</option><option value="status">自定义状态</option>
      </select></label>
      <label>日期<input type="date" name="day" defaultValue={currentDay} required /></label>
      <label>名称<input name="title" maxLength={120} placeholder={kind === 'action' ? '例如：参加第二轮面试' : '例如：等待 HR 回复'} required /></label>
      <button className="primary" disabled={pending}>保存到时间线</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {data.loading && <p role="status">正在加载时间线…</p>}
    {data.error && <div role="alert">{data.error.message} <button onClick={data.retry}>重试</button></div>}
    {data.data && <>
      <label className="inline"><input type="checkbox" checked={history} onChange={event => setHistory(event.target.checked)} />显示全部自定义状态记录</label>
      <p className="calendar-summary">{items.length} 条记录 · {items.filter(item => item.kind === 'action' && item.day >= currentDay).length} 项今日及以后安排</p>
      <div ref={scroll} className="calendar-scroll" tabIndex={0} role="region" aria-label="按日期横向浏览">
        <ol className="calendar-days">{ordered.map(([day, entries]) => <li ref={day === currentDay ? todayColumn : null} className={day === currentDay ? 'calendar-today' : ''} key={day}>
          <div className="calendar-entry-stack">{entries.length === 0 && <p>暂无记录</p>}
          {[...entries].sort((a, b) => priority[group(a)] - priority[group(b)] || a.company.localeCompare(b.company, 'zh-CN') || a.id.localeCompare(b.id)).map((item, index) => <article
            className={'calendar-card calendar-' + group(item)} style={{ '--card-shift': (index % 3) * 3 + '%' }} key={item.id + ':' + item.kind}>
            <strong>{label(item)}</strong>
            {item.day > currentDay && <span className="badge">未来日期</span>}
            {item.fromStage && <small>原阶段：{stages[item.fromStage]}</small>}
            <button className="calendar-job" onClick={() => open(item.applicationId)}>{item.company} · {item.jobTitle}</button>
            {['status', 'action'].includes(item.kind) && <button type="button" className="calendar-delete" disabled={pending}
              aria-label={'移除' + label(item)} onClick={() => void mutate('/applications/' + byId(item.applicationId) + '/timeline/' + byId(item.id), { method: 'DELETE' })}>移除</button>}
          </article>)}</div>
          <header><time dateTime={day}>{dayLabel.format(new Date(day + 'T00:00:00Z'))}</time> <small>{day === currentDay ? '今天' : day.slice(0, 4)}</small></header>
        </li>)}</ol>
      </div>
    </>}
  </section>;
}
