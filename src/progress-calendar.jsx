import React, { useState } from 'react';
import { byId, request, stages, today, useResource } from './api.js';

const label = entry => entry.title ?? (entry.kind === 'applied' ? '实际投递' : stages[entry.stage]);
const category = { applied: '投递', stage: '阶段变化', status: '自定义状态', action: '安排' };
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
  const items = data.data?.items ?? [];
  const currentDay = data.data?.today ?? today();
  const days = new Map([[currentDay, []]]);
  const latest = new Map();
  for (const item of items) {
    if (!days.has(item.day)) days.set(item.day, []);
    if (item.kind !== 'action') {
      const previous = latest.get(item.applicationId);
      if (!previous || item.createdAt > previous.createdAt) latest.set(item.applicationId, item);
    }
  }
  for (const item of items) {
    if (history || item.kind === 'action' || latest.get(item.applicationId) === item) days.get(item.day).push(item);
  }
  for (const [day, entries] of days) if (!entries.length && day !== currentDay) days.delete(day);
  const ordered = [...days].sort(([a], [b]) => a.localeCompare(b));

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
      {applications?.length > 0 && <button type="button" aria-expanded={form}
        onClick={() => { setError(''); setForm(value => !value); }}>{form ? '取消添加' : '添加状态或动作'}</button>}
    </div>
    {form && <form className="calendar-form" onSubmit={submit}>
      <label>关联投递<select name="application" required>{applications?.map(item =>
        <option key={item.id} value={item.id}>{item.company} · {item.title}</option>)}</select></label>
      <label>类型<select name="kind" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="action">日期动作</option><option value="status">自定义状态</option>
      </select></label>
      <label>日期<input type="date" name="day" defaultValue={currentDay} max={kind === 'status' ? currentDay : undefined} required /></label>
      <label>名称<input name="title" maxLength={120} placeholder={kind === 'action' ? '例如：参加第二轮面试' : '例如：等待 HR 回复'} required /></label>
      <button className="primary" disabled={pending}>保存到时间线</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {data.loading && <p role="status">正在加载时间线…</p>}
    {data.error && <div role="alert">{data.error.message} <button onClick={data.retry}>重试</button></div>}
    {data.data && <>
      <label className="inline"><input type="checkbox" checked={history} onChange={event => setHistory(event.target.checked)} />显示全部自定义状态记录</label>
      <p className="calendar-summary">{items.length} 条记录 · {items.filter(item => item.kind === 'action' && item.day >= currentDay).length} 项今日及以后安排</p>
      <div className="calendar-scroll" tabIndex={0} role="region" aria-label="按日期横向浏览">
        <ol className="calendar-days">{ordered.map(([day, entries]) => <li className={day === currentDay ? 'calendar-today' : ''} key={day}>
          <header><time dateTime={day}>{dayLabel.format(new Date(day + 'T00:00:00Z'))}</time> <small>{day === currentDay ? '今天' : day.slice(0, 4)}</small></header>
          {entries.length === 0 && <p>暂无记录</p>}
          {entries.map(item => <article key={item.id + ':' + item.kind}>
            <small>{category[item.kind]}{latest.get(item.applicationId)?.id === item.id && ' · 最新状态'}</small>
            <strong>{label(item)}</strong>
            {item.fromStage && <small>原阶段：{stages[item.fromStage]}</small>}
            <button className="calendar-job" onClick={() => open(item.applicationId)}>{item.company} · {item.jobTitle}</button>
            {['status', 'action'].includes(item.kind) && <button type="button" className="calendar-delete" disabled={pending}
              aria-label={'移除' + label(item)} onClick={() => void mutate('/applications/' + byId(item.applicationId) + '/timeline/' + byId(item.id), { method: 'DELETE' })}>移除</button>}
          </article>)}
        </li>)}</ol>
      </div>
    </>}
  </section>;
}
