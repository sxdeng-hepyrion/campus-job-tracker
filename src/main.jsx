import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { request, useResource, stages, stageLabel, jobStates, today, dateLabel, byId, safeLink } from './api.js';
import './style.css';
import { ProgressCalendar } from './progress-calendar.jsx';

const initial = { q: '', cities: [], industries: [], cohorts: [], hideClosed: true, sort: 'newest', page: 1 };
const pageSize = 24;
const modeLabels = { enabled: '开启', muted: '静音', hidden: '隐藏' };
const getView = () => location.hash === '#progress' ? 'progress' : 'jobs';

function Dialog({ title, close, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      else document.querySelector('main h2')?.focus();
    };
  }, []);
  useEffect(() => { ref.current.querySelector('h2').focus(); }, [title]);
  return <dialog ref={ref} onCancel={event => { event.preventDefault(); close(); }} aria-labelledby="dialog-title">
    <div className="dialog-header"><h2 id="dialog-title" tabIndex="-1">{title}</h2><button type="button" className="icon" onClick={close} aria-label="关闭">×</button></div>
    {children}
  </dialog>;
}

function Remote({ resource, children }) {
  if (resource.loading) return <p role="status" className="notice">正在加载…</p>;
  if (resource.error) return <div className="notice"><p role="alert">{resource.error.message}</p><button onClick={resource.retry}>重试</button></div>;
  return resource.data ? children(resource.data) : null;
}

function FormError({ error }) {
  return error && <p role="alert" className="error">{error.message}</p>;
}

function AuthForm({ onSuccess }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError(null);
    try { onSuccess(await request(register ? '/auth/register' : '/auth/login', { method: 'POST', body })); }
    catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }
  return <form className="form" onSubmit={submit}>
    <p>登录后可在不同设备查看你的投递记录。</p>
    <label>邮箱<input name="email" autoComplete="email" type="email" required /></label>
    <label>密码<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'} required /></label>
    <FormError error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{busy ? '请稍候…' : register ? '注册并登录' : '登录'}</button>
    <button type="button" disabled={busy} onClick={() => { setError(null); setRegister(value => !value); }}>{register ? '已有账号，去登录' : '创建账号'}</button></div>
  </form>;
}

function Board({ filters, setFilters, resource, appliedCount, showJob }) {
  const [keyword, setKeyword] = useState(filters.q);
  const [allCities, setAllCities] = useState(false);
  const results = useRef(null);
  const cityToggle = useRef(null);
  const reset = () => { setKeyword(''); setFilters(initial); };
  const update = (key, value) => setFilters(previous => ({ ...previous, [key]: value, page: 1 }));
  const facets = useRef({});
  if (resource.data?.facets) facets.current = resource.data.facets;
  function toggle(key, item) {
    const selected = filters[key];
    if (key === 'cities' && !allCities && selected.includes(item) && !facets.current.cities?.slice(0, 12).includes(item)) {
      cityToggle.current?.focus();
    }
    update(key, selected.includes(item) ? selected.filter(value => value !== item) : [...selected, item]);
  }
  function changePage(page) {
    setFilters(previous => ({ ...previous, page }));
    results.current?.focus();
  }
  return <>
    <div className="hero"><div className="wrap hero-content"><div><p>校招同行</p><h1>校招机会</h1></div>
      <div className="summary"><span>招聘开放<strong>{resource.data?.openCount ?? '—'}</strong></span><span>已记录投递<strong>{appliedCount ?? '—'}</strong></span></div>
    </div></div>
    <main className="wrap layout">
      <section className="panel filters" aria-label="职位筛选">
        <form className="search" onSubmit={event => { event.preventDefault(); update('q', keyword.trim()); }}>
          <input aria-label="搜索公司或职位" placeholder="搜索公司或职位" value={keyword} onChange={event => setKeyword(event.target.value)} />
          <button className="primary">搜索</button>
        </form>
        <details className="filter-details" open={window.matchMedia('(min-width: 561px)').matches}><summary>筛选条件（已选 {filters.cities.length + filters.industries.length + filters.cohorts.length} 项）</summary>
          {Object.entries({ cities: '城市', industries: '行业', cohorts: '届别' }).map(([key, label]) => {
            const options = facets.current[key] || [];
            const compact = key === 'cities' && options.length > 12;
            const visible = compact && !allCities ? options.slice(0, 12) : options;
            return <fieldset key={key}><legend>{label}</legend><div className="chips">
              <button aria-pressed={!filters[key].length} onClick={() => update(key, [])}>不限</button>
              {[...new Set([...visible, ...filters[key]])].map(item => <button key={item} aria-pressed={filters[key].includes(item)} onClick={() => toggle(key, item)}>{item}</button>)}
              {compact && <button ref={cityToggle} aria-expanded={allCities} onClick={() => setAllCities(value => !value)}>{allCities ? '收起城市' : '更多城市'}</button>}
            </div></fieldset>;
          })}
        </details>
      </section>
      <div className="panel toolbar">
        <h2 ref={results} tabIndex="-1">职位列表 <small aria-live="polite">{resource.data ? resource.data.total.toLocaleString('zh-CN') + ' 个结果' : ''}</small></h2>
        <div className="actions">
          <label className="inline"><input type="checkbox" checked={filters.hideClosed} onChange={event => update('hideClosed', event.target.checked)} />隐藏已截止</label>
          <select aria-label="排序" value={filters.sort} onChange={event => update('sort', event.target.value)}><option value="newest">最新录入</option><option value="deadline">截止从近到远</option></select>
          <button onClick={reset}>重置筛选</button>
        </div>
      </div>
      <Remote resource={resource}>{({ items, total }) => items.length ? <>
        <div className="cards">{items.map(job => <button className="job-card" key={job.id} onClick={() => showJob(job.id)}>
          <span className="badges"><span className={'badge ' + job.status}>{jobStates[job.status]}</span>{job.demo && <span className="badge">演示</span>}</span>
          <strong>{job.company}</strong><span className="job-title">{job.title}</span>
          <span className="muted">{job.cities.join('、')} · {job.cohort}</span>
          <span className="deadline">{job.longOpen ? '长期开放' : job.status === 'upcoming' ? '开始 ' + dateLabel(job.startsAt) : job.deadline ? '截止 ' + dateLabel(job.deadline) : '截止时间待确认'}</span>
        </button>)}</div>
        {total > pageSize && <nav className="pagination" aria-label="职位分页"><button disabled={filters.page <= 1} onClick={() => changePage(filters.page - 1)}>上一页</button>
          <form className="page-jump" onSubmit={event => {
            event.preventDefault();
            const target = Number(new FormData(event.currentTarget).get('page'));
            if (target !== filters.page) changePage(target);
          }}>
            <select name="page" aria-label="跳转到职位页" key={filters.page} defaultValue={filters.page}>
              {Array.from({ length: Math.ceil(total / pageSize) }, (_, index) => <option key={index + 1} value={index + 1}>第 {index + 1} 页</option>)}
            </select>
            <button type="submit">跳转</button>
          </form>
          <button disabled={filters.page >= Math.ceil(total / pageSize)} onClick={() => changePage(filters.page + 1)}>下一页</button>
          <small className="page-range">显示第 {(filters.page - 1) * pageSize + 1}–{Math.min(filters.page * pageSize, total)} 条，共 {total.toLocaleString('zh-CN')} 条</small></nav>}
      </> : <div className="notice"><p>{total ? '此页暂无职位。' : '没有符合条件的职位。'}</p><button onClick={reset}>重置筛选</button></div>}</Remote>
    </main>
  </>;
}

function JobDetail({ id, existing, record, openApplication }) {
  const resource = useResource('/jobs/' + byId(id));
  return <Remote resource={resource}>{job => <>
    <div className="badges"><span className={'badge ' + job.status}>{jobStates[job.status]}</span>{job.demo && <span className="badge">演示</span>}</div>
    <h3>{job.title}</h3><p>{job.company}</p>
    <dl><dt>城市</dt><dd>{job.cities.join('、')}</dd><dt>行业</dt><dd>{job.industry}</dd><dt>届别</dt><dd>{job.cohort}</dd>
      <dt>开始时间</dt><dd>{dateLabel(job.startsAt)}</dd><dt>截止时间</dt><dd>{job.longOpen ? '长期开放' : dateLabel(job.deadline)}</dd><dt>来源</dt><dd>{job.sourceName}</dd></dl>
    {job.description && <p>{job.description}</p>}
    <div className="actions">{safeLink(job.sourceUrl) ? <a className="button" href={safeLink(job.sourceUrl)} target="_blank" rel="noopener noreferrer">前往招聘原站</a> : <span className="muted">暂无来源链接</span>}
    {existing ? <button className="primary" onClick={() => openApplication(existing.id)}>查看投递记录</button> : <button className="primary" onClick={() => record(job)}>记录已投递</button>}</div>
  </>}</Remote>;
}

function ApplicationForm({ job, record, onSave, onConflict }) {
  const [selectedStage, setSelectedStage] = useState(record?.stage ?? 'applied');
  const [stageDay, setStageDay] = useState(record?.stageOn ?? today());
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  async function submit(event) {
    event.preventDefault();
    if (pending.current?.inFlight) return;
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (Object.hasOwn(body, 'stageRound')) body.stageRound = body.stageRound ? Number(body.stageRound) : null;
    if (job) body.jobId = job.id;
    if (record) body.version = record.version;
    for (const field of ['sourceUrl', 'note']) {
      if (body[field] === '') {
        if (record) body[field] = null;
        else delete body[field];
      }
    }
    const signature = JSON.stringify(body);
    const key = pending.current?.signature === signature ? pending.current.key : crypto.randomUUID();
    pending.current = { signature, key, inFlight: true };
    setBusy(true);
    setError(null);
    try {
      const path = record ? '/applications/' + byId(record.id) : '/applications';
      onSave(await request(path, { method: record ? 'PATCH' : 'POST', body, headers: { 'Idempotency-Key': key } }));
    } catch (failure) {
      setError(failure);
    } finally {
      pending.current.inFlight = false;
      setBusy(false);
    }
  }
  return <form className="form" onSubmit={submit}>
    {job && <p className="subject">{job.company} · {job.title}</p>}
    {!job && !record?.jobId && <>
      <label>公司<input name="company" required maxLength={120} defaultValue={record?.company} /></label>
      <label>职位<input name="title" required maxLength={120} defaultValue={record?.title} /></label>
    </>}
    <label>实际投递日期<input type="date" name="appliedOn" required max={today()} defaultValue={record?.appliedOn || today()} /></label>
    {!job && <label>阶段<select name="stage" value={selectedStage} onChange={event => { setSelectedStage(event.target.value); setStageDay(today()); }}>{Object.entries(stages).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
    {!job && ['interview', 'assessment'].includes(selectedStage) && <label>轮次（可选）<input type="number" name="stageRound" min="1" max="99" step="1" placeholder="未指定" defaultValue={record?.stageRound ?? ''} onChange={() => setStageDay(today())} /></label>}
    {!job && <label>状态日期<input type="date" name="stageOn" required value={stageDay} onChange={event => setStageDay(event.target.value)} /></label>}
    {!job && <>
      <label>来源链接（可选）<input name="sourceUrl" type="url" maxLength={2048} defaultValue={record?.sourceUrl || ''} /></label>
      <label>备注（可选）<textarea name="note" rows="3" maxLength={2000} defaultValue={record?.note || ''} /></label>
    </>}
    <FormError error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{busy ? '正在保存…' : job ? '确认已投递' : '保存记录'}</button>
    {error?.status === 409 && onConflict && <button type="button" onClick={onConflict}>重新加载当前记录</button>}</div>
  </form>;
}

function ApplicationHistory({ application, events }) {
  const entries = [...events];
  if (!entries.some(event => event.kind === 'created' && event.toStage === 'applied' && event.effectiveOn === application.appliedOn)) {
    entries.push({ id: 'actual-application', kind: 'actual_application', toStage: 'applied', effectiveOn: application.appliedOn });
  }
  const days = new Map();
  for (const event of entries) {
    const day = event.effectiveOn ?? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(event.occurredAt));
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(event);
  }
  const ordered = [...days].sort(([a], [b]) => a.localeCompare(b));
  return <section className="timeline" aria-labelledby="timeline-heading">
    <div className="timeline-heading"><h3 id="timeline-heading">进度时间线</h3><span className={'badge ' + application.stage}>当前 · {stageLabel(application.stage, application.stageRound)}</span></div>
    <div className="calendar-scroll history-scroll" tabIndex={0} role="region" aria-label="按日期横向浏览完整投递历史">
      <ol className="calendar-days history-days">{ordered.map(([day, dayEvents]) => <li key={day}>
        <div className="calendar-entry-stack">{dayEvents.sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '') || a.id.localeCompare(b.id)).map(event =>
          <article className={'calendar-card calendar-' + event.toStage} key={event.id}>
            <strong>{event.kind === 'actual_application' ? '实际投递' : stageLabel(event.toStage, event.stageRound)}</strong>
            {event.fromStage && <p>由{stageLabel(event.fromStage)}更新为{stageLabel(event.toStage, event.stageRound)}</p>}
          </article>)}</div>
        <header><time dateTime={day}>{dateLabel(day)}</time></header>
      </li>)}</ol>
    </div>
  </section>;
}

function ApplicationDetail({ id, revision, save, remove }) {
  const resource = useResource('/applications/' + byId(id), revision);
  const editHeading = useRef(null);
  const [deleting, setDeleting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState(null);
  async function erase(application) {
    setDeleting(true);
    setError(null);
    try {
      await request('/applications/' + byId(id), { method: 'DELETE', headers: { 'If-Match': '"' + application.version + '"' } });
      remove();
    } catch (failure) { setError(failure); }
    finally { setDeleting(false); }
  }
  return <Remote resource={resource}>{({ application, events }) => <>
    <h3>{application.company} · {application.title}</h3>
    <div className="actions">
      <button type="button" onClick={() => editHeading.current?.focus()}>更新进度</button>
      {safeLink(application.sourceUrl) && <a href={safeLink(application.sourceUrl)} target="_blank" rel="noopener noreferrer">查看投递来源</a>}
    </div>
    <ApplicationHistory application={application} events={events} />
    <h3 ref={editHeading} tabIndex="-1">更新投递记录</h3>
    <ApplicationForm key={application.version} record={application} onSave={save} onConflict={resource.retry} />
    <div className="actions">{confirming ? <>
      <span>删除这条投递及其时间线？</span><button className="danger" disabled={deleting} onClick={() => erase(application)}>确认删除</button>
      <button disabled={deleting} onClick={() => { setError(null); setConfirming(false); }}>取消</button>
    </> : <button className="danger" onClick={() => setConfirming(true)}>删除记录</button>}
    {error?.status === 409 && <button onClick={() => { setError(null); resource.retry(); }}>重新加载当前记录</button>}</div>
    <FormError error={error} />
  </>}</Remote>;
}

function StageOverview({ items, stage, setStage }) {
  const counts = Object.fromEntries(Object.keys(stages).map(key => [key, 0]));
  for (const item of items) counts[item.stage]++;
  return <section className="panel stage-overview" aria-labelledby="overview-heading">
    <h2 id="overview-heading">投递阶段分布 <small>共 {items.length} 条</small></h2>
    <ul>{Object.entries(stages).map(([key, label]) => <li key={key}>
      <button type="button" className={'stage-tile ' + key} aria-pressed={stage === key}
        onClick={() => setStage(stage === key ? '' : key)}>
        <span>{label}</span><strong>{counts[key]}</strong>
        <span className="stage-track" aria-hidden="true"><span style={{ width: (items.length ? counts[key] / items.length * 100 : 0) + '%' }} /></span>
      </button>
    </li>)}</ul>
  </section>;
}

function Progress({ user, auth, resource, overview, revision, stage, setStage, add, open }) {
  return <><div className="hero"><div className="wrap hero-content"><div><p>校招同行</p><h1>我的进度</h1></div></div></div>
    <main className="wrap layout">
      {user ? <>
        <ProgressCalendar key={user.id} applications={overview} revision={revision} open={open} />
        {overview && <StageOverview items={overview} stage={stage} setStage={setStage} />}
        <div className="panel toolbar"><h2 tabIndex="-1">投递记录 <small>{resource.data?.total ?? ''}</small></h2>
          <div className="actions"><select aria-label="筛选投递阶段" value={stage} onChange={event => setStage(event.target.value)}><option value="">全部阶段</option>
            {Object.entries(stages).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select><button className="primary" onClick={add}>手动添加或修改</button></div>
        </div>
        <Remote resource={resource}>{({ items }) => items.length ? <ul className="applications">
          {items.map(item => <li key={item.id}><button onClick={() => open(item.id)}><span><strong>{item.company}</strong><span className="job-title">{item.title}</span></span>
            <span><span className={'badge ' + item.stage}>{stageLabel(item.stage, item.stageRound)}</span><time dateTime={item.stageOn}>状态日期 {dateLabel(item.stageOn)}</time></span></button></li>)}
        </ul> : <div className="notice"><p>{stage ? '此阶段暂无投递记录。' : '还没有投递记录。你可以从职位详情记录，也可以手动添加。'}</p>
          <button onClick={stage ? () => setStage('') : add}>{stage ? '查看全部阶段' : '添加投递记录'}</button></div>}</Remote>
      </> : <div className="notice"><p>登录后记录并查看求职进度。</p><button className="primary" onClick={auth}>登录</button></div>}
    </main></>;
}

function Companion({ open, setOpen, care, closeCare, guest, view }) {
  const mood = care?.kind ?? (open ? 'hello' : 'idle');
  const button = useRef(null);
  return <aside className={'pet pet-' + mood} aria-label="站内桌宠">
    <button ref={button} className="pet-button" aria-label="桌宠小团" aria-expanded={open} aria-controls="pet-content" onClick={() => open ? closeCare() : setOpen(true)}>
      <span aria-hidden="true" className="pet-art"><span className="pet-ears" /><span className="pet-face"><i /><i /><b /></span></span>
      <span className="pet-label"><strong>小团</strong><small>桌宠</small></span>
    </button>
    <div id="pet-content" hidden={!open} className="pet-content">
      {care ? <p role="status">{care.message}</p> : <p>你好。你可以按自己的安排查看和更新进度。</p>}
      {guest && <p className="muted">登录并记录投递后，小团会根据进度给你留言。</p>}
      <div className="actions">{view !== 'progress' && <a className="button" href="#progress">查看进度</a>}
        <button onClick={() => { button.current?.focus(); closeCare(); }}>收起</button></div>
    </div>
  </aside>;
}

function Settings({ mode, update, signOut }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function change(action) {
    setBusy(true);
    setError(null);
    try { await action(); } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }
  return <>
    <fieldset><legend>桌宠</legend>
      {Object.entries(modeLabels).map(([value, label]) => <label className="inline setting" key={value}>
        <input type="radio" name="mode" checked={mode === value} disabled={busy} onChange={() => change(() => update(value))} />{label}</label>)}
    </fieldset>
    <FormError error={error} />
    <button disabled={busy} onClick={() => change(signOut)}>退出登录</button>
  </>;
}

function App() {
  const [view, setView] = useState(getView);
  const [filters, setFilters] = useState(initial);
  const [stage, setStage] = useState('');
  const [user, setUser] = useState(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionError, setSessionError] = useState(null);
  const [revision, setRevision] = useState(0);
  const [modal, setModal] = useState(null);
  const activeModal = useRef(null);
  function navigateModal(value) {
    activeModal.current = value;
    setModal(value);
  }
  const [authIntent, setAuthIntent] = useState(null);
  const [mode, setMode] = useState(null);
  const [care, setCare] = useState(null);
  const [petOpen, setPetOpen] = useState(false);
  const [message, setMessage] = useState('');
  const deliveryGate = useRef({ version: 0, mode: null });
  const params = new URLSearchParams({ q: filters.q, sort: filters.sort, hideClosed: String(filters.hideClosed), page: String(filters.page), pageSize: String(pageSize) });
  for (const key of ['cities', 'industries', 'cohorts']) for (const value of filters[key]) params.append(key, value);
  const jobs = useResource('/jobs?' + params);
  const allApplications = useResource(user ? '/applications' : null, revision);
  const stageApplications = useResource(user && view === 'progress' && stage ? '/applications?stage=' + byId(stage) : null, revision);
  const existing = allApplications.data?.items.find(item => item.jobId && item.jobId === modal?.id);
  const access = allApplications.error?.status;
  function receive(careMessage, version) {
    const gate = deliveryGate.current;
    if (careMessage && gate.version === version && gate.mode === 'enabled') { setCare(careMessage); setPetOpen(true); }
  }
  function clearPet() { setCare(null); setPetOpen(false); }
  function syncMode(value) {
    deliveryGate.current.mode = value;
    setMode(value);
  }
  function loadSession(signal) {
    setSessionError(null);
    request('/auth/me', { signal }).then(data => {
      if (!signal?.aborted) setUser(data.user ?? data);
    }, error => { if (!signal?.aborted && error.status !== 401) setSessionError(error); })
      .finally(() => { if (!signal?.aborted) setSessionReady(true); });
  }
  useEffect(() => {
    const controller = new AbortController();
    loadSession(controller.signal);
    const route = () => { setView(getView()); navigateModal(null); setMessage(''); clearPet(); };
    window.addEventListener('hashchange', route);
    return () => { controller.abort(); window.removeEventListener('hashchange', route); };
  }, []);
  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    request('/care/preferences', { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) syncMode(data.mode); },
      () => { if (!controller.signal.aborted) syncMode(null); }
    );
    return () => controller.abort();
  }, [user]);
  useEffect(() => {
    if (!user || view !== 'progress' || mode === null) return;
    let current = true;
    const version = deliveryGate.current.version;
    request('/care/waiting-check', { method: 'POST' }).then(data => { if (current) receive(data.care, version); }).catch(() => {});
    return () => { current = false; };
  }, [user, view, mode === null]);
  useEffect(() => {
    if (access !== 401) return;
    deliveryGate.current.version++;
    setUser(null);
    syncMode(null);
    clearPet();
    navigateModal(null);
    setMessage('登录已过期，请重新登录。');
  }, [access]);
  function auth(intent = null) { setAuthIntent(intent); navigateModal({ type: 'auth' }); }
  function openApplication(id) { navigateModal({ type: 'application', id }); }
  function openJob(id) { navigateModal({ type: 'job', id }); }
  function closeModal() { navigateModal(null); }
  async function afterAuth(data) {
    try {
      const preferences = await request('/care/preferences');
      syncMode(preferences.mode);
    } catch {
      syncMode(null);
    }
    setUser(data.user ?? data);
    setRevision(value => value + 1);
    if (activeModal.current === modal) {
      navigateModal(authIntent);
      setAuthIntent(null);
    }
  }
  function save(data, version) {
    setRevision(value => value + 1);
    if (activeModal.current === modal) navigateModal(null);
    setMessage('投递记录已保存。');
    receive(data.care, version);
  }
  async function updateMode(value) {
    const version = ++deliveryGate.current.version;
    if (value !== 'enabled') clearPet();
    const data = await request('/care/preferences', { method: 'PUT', body: { mode: value } });
    if (deliveryGate.current.version === version) syncMode(data.mode);
  }
  async function signOut() {
    await request('/auth/logout', { method: 'POST' });
    deliveryGate.current.version++;
    setUser(null);
    syncMode(null);
    clearPet();
    navigateModal(null);
    setMessage('已退出登录。');
  }
  const version = deliveryGate.current.version;
  const titles = { auth: '账号登录', job: '职位详情', confirm: '记录已投递', application: '投递详情', manual: '手动添加或修改', settings: '账号与桌宠设置' };
  return <>
    <header className="top"><div className="wrap nav"><a className="brand" href="#jobs"><span className="brand-mark" aria-hidden="true">行</span>校招同行</a>
      <nav aria-label="主导航"><a href="#jobs" aria-current={view === 'jobs' ? 'page' : undefined}>校招机会</a>
      <a href="#progress" aria-current={view === 'progress' ? 'page' : undefined}>我的进度</a></nav>
      <button className="account" onClick={() => user ? navigateModal({ type: 'settings' }) : auth()}>{user ? '设置' : '登录'}</button>
    </div></header>
    {sessionError && <div className="wrap notice"><span role="alert">暂时无法读取登录状态。</span> <button onClick={() => loadSession()}>重试</button></div>}
    <p className={message ? 'wrap flash' : 'sr-only'} role="status">{message}</p>
    {sessionReady && !sessionError && !modal && (!user || (mode && mode !== 'hidden')) && <Companion open={petOpen} setOpen={setPetOpen} care={care} closeCare={clearPet} guest={!user} view={view} />}
    {view === 'jobs' ? <Board filters={filters} setFilters={setFilters} resource={jobs} appliedCount={allApplications.data?.appliedCount} showJob={openJob} />
      : <Progress user={user} auth={() => auth()} resource={stage ? stageApplications : allApplications} overview={allApplications.data?.items} revision={revision} stage={stage} setStage={setStage} add={() => navigateModal({ type: 'manual' })} open={openApplication} />}
    {modal && <Dialog title={titles[modal.type]} close={closeModal}>
      {modal.type === 'auth' && <AuthForm onSuccess={afterAuth} />}
      {modal.type === 'job' && <JobDetail id={modal.id} existing={existing} openApplication={openApplication} record={job => user ? navigateModal({ type: 'confirm', job }) : auth({ type: 'job', id: job.id })} />}
      {modal.type === 'confirm' && <ApplicationForm job={modal.job} onSave={data => save(data, version)} />}
      {modal.type === 'manual' && <>
        {allApplications.data?.items.length > 0 && <form className="form" onSubmit={event => {
          event.preventDefault();
          const id = new FormData(event.currentTarget).get('existing');
          if (id) openApplication(id);
        }}>
          <label>修改已有投递<select name="existing" defaultValue="" required>
            <option value="">请选择记录</option>
            {allApplications.data.items.map(item => <option key={item.id} value={item.id}>{item.company} · {item.title} · {stages[item.stage]} · {item.appliedOn}</option>)}
          </select></label>
          <div><button type="submit">打开已有记录</button></div>
        </form>}
        <h3>补录投递</h3>
        <ApplicationForm onSave={data => save(data, version)} />
      </>}
      {modal.type === 'application' && <ApplicationDetail id={modal.id} revision={revision} save={data => save(data, version)} remove={() => {
        setRevision(value => value + 1); clearPet(); if (activeModal.current === modal) closeModal(); setMessage('已删除投递记录。');
      }} />}
      {modal.type === 'settings' && <Settings mode={mode} update={updateMode} signOut={signOut} />}
    </Dialog>}
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
