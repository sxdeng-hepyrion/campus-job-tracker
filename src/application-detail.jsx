import React, { useEffect, useRef, useState } from 'react';
import { byId, dateLabel, request, safeLink, stageLabel, stages, today, useResource } from './api.js';

export function StageFields({ draft, setDraft, errors = {}, minimum }) {
  function change(field, value) {
    setDraft(previous => ({
      ...previous, [field]: value,
      ...(field === 'stage' ? { stageRound: '' } : {}),
      ...(['stage', 'stageRound'].includes(field) && !previous.dateChosen ? { stageOn: today() } : {}),
      ...(field === 'stageOn' ? { dateChosen: true } : {})
    }));
  }
  return <>
    <label>阶段<select name="stage" value={draft.stage} onChange={event => change('stage', event.target.value)}>
      {Object.entries(stages).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select><FieldError value={errors.stage} /></label>
    {['assessment', 'interview'].includes(draft.stage) && <label>轮次（可选）
      <input name="stageRound" type="number" min="1" max="99" step="1" value={draft.stageRound} onChange={event => change('stageRound', event.target.value)} placeholder="未指定" />
      <FieldError value={errors.stageRound} />
    </label>}
    <label>状态日期<input name="stageOn" type="date" required min={minimum} value={draft.stageOn} onChange={event => change('stageOn', event.target.value)} />
      <FieldError value={errors.stageOn} />
    </label>
    {draft.stageOn > today() && <p className="badge">未来日期</p>}
  </>;
}

export function FieldError({ value }) {
  return value && <span className="error">{typeof value === 'string' ? value : '请检查此字段'}</span>;
}

function MutationError({ error, reload }) {
  return error && <div role="alert" className="error">
    <p>{error.message}</p>
    {error.status === 409 && <button type="button" onClick={reload}>重新加载当前记录</button>}
  </div>;
}

function useMutation(done) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const pending = useRef(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function submit(path, method, body, headers = {}) {
    if (pending.current?.inFlight) return;
    const signature = JSON.stringify({ path, method, body });
    const key = pending.current?.signature === signature ? pending.current.key : crypto.randomUUID();
    pending.current = { signature, key, inFlight: true };
    setBusy(true);
    setError(null);
    try {
      const data = await request(path, { method, body, headers: { 'Idempotency-Key': key, ...headers } });
      done(data);
    } catch (failure) {
      if (mounted.current) setError(failure);
    } finally {
      pending.current.inFlight = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { busy, error, submit };
}

const initialProgress = event => ({
  stage: event?.toStage ?? 'applied', stageRound: event?.stageRound ?? '',
  stageOn: event?.effectiveOn ?? today(), dateChosen: !!event
});

function ProgressEditor({ application, event, saved, reload, cancel }) {
  const heading = useRef(null);
  useEffect(() => { if (event) heading.current?.focus(); }, [event]);
  const [draft, setDraft] = useState(() => event ? initialProgress(event) : {
    ...initialProgress(), stage: application.stage, stageRound: application.stageRound ?? ''
  });
  const { busy, error, submit } = useMutation(saved);
  function save(formEvent) {
    formEvent.preventDefault();
    const path = '/applications/' + byId(application.id) + '/events' + (event ? '/' + byId(event.id) : '');
    void submit(path, event ? 'PATCH' : 'POST', {
      version: application.version, stage: draft.stage, stageOn: draft.stageOn,
      stageRound: ['interview', 'assessment'].includes(draft.stage) && draft.stageRound !== '' ? Number(draft.stageRound) : null
    });
  }
  return <form className="form editor-panel" onSubmit={save}>
    <h3 ref={heading} tabIndex="-1">{event ? '纠正这条进展' : '添加进展'}</h3>
    <StageFields draft={draft} setDraft={setDraft} errors={error?.fields} minimum={application.appliedOn} />
    <MutationError error={error} reload={reload} />
    <div className="actions"><button className="primary" disabled={busy}>{busy ? '正在保存…' : event ? '保存纠错' : '添加进展'}</button>
      {cancel && <button type="button" disabled={busy} onClick={cancel}>取消纠错</button>}</div>
  </form>;
}

function BaseEditor({ application, saved, reload }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(['company', 'title', 'appliedOn', 'sourceUrl', 'note'].map(key => [key, application[key] ?? ''])));
  const { busy, error, submit } = useMutation(saved);
  const field = key => ({ value: draft[key], onChange: event => setDraft(previous => ({ ...previous, [key]: event.target.value })) });
  return <form className="form editor-panel" onSubmit={event => {
    event.preventDefault();
    void submit('/applications/' + byId(application.id), 'PATCH', {
      ...draft, sourceUrl: draft.sourceUrl || null, note: draft.note || null, version: application.version
    });
  }}>
    <h3 tabIndex="-1">基础资料</h3>
    <label>公司<input name="company" required maxLength={120} {...field('company')} /><FieldError value={error?.fields?.company} /></label>
    <label>职位<input name="title" required maxLength={120} {...field('title')} /><FieldError value={error?.fields?.title} /></label>
    <label>实际投递日期<input name="appliedOn" type="date" required max={today()} {...field('appliedOn')} /><FieldError value={error?.fields?.appliedOn} /></label>
    <label>来源链接（可选）<input name="sourceUrl" type="url" maxLength={2048} {...field('sourceUrl')} /><FieldError value={error?.fields?.sourceUrl} /></label>
    <label>备注（可选）<textarea name="note" maxLength={2000} rows="3" {...field('note')} /><FieldError value={error?.fields?.note} /></label>
    <MutationError error={error} reload={reload} />
    <button className="primary" disabled={busy}>{busy ? '正在保存…' : '保存基础资料'}</button>
  </form>;
}

function History({ application, events, correct, remove }) {
  const entries = [...events];
  if (!entries.some(event => event.toStage === 'applied' && event.effectiveOn === application.appliedOn && event.kind === 'created')) {
    entries.push({ id: 'actual-application', kind: 'actual_application', toStage: 'applied', effectiveOn: application.appliedOn, sequence: -1 });
  }
  entries.sort((a, b) => a.effectiveOn.localeCompare(b.effectiveOn) || a.sequence - b.sequence);
  const days = new Map();
  for (const event of entries) {
    if (!days.has(event.effectiveOn)) days.set(event.effectiveOn, []);
    days.get(event.effectiveOn).push(event);
  }
  return <section className="timeline" aria-labelledby="timeline-heading">
    <h3 id="timeline-heading">进度时间线</h3>
    <div className="calendar-scroll history-scroll" tabIndex={0} role="region" aria-label="按日期横向浏览完整投递历史">
      <ol className="calendar-days history-days">{[...days].map(([day, dayEvents]) => <li key={day}>
        <div className="calendar-entry-stack">{dayEvents.map(event => <article className={'calendar-card calendar-' + event.toStage} key={event.id}>
          <strong>{event.kind === 'actual_application' ? '实际投递' : stageLabel(event.toStage, event.stageRound)}</strong>
          {day > today() && <span className="badge">未来日期</span>}
          {event.fromStage && <p>由{stageLabel(event.fromStage)}更新为{stageLabel(event.toStage, event.stageRound)}</p>}
          {event.kind !== 'actual_application' && event.kind !== 'created' && <div className="actions">
            <button type="button" onClick={() => correct(event)}>纠错</button>
            {event.kind !== 'created' && <button type="button" onClick={() => remove(event)}>移除</button>}
          </div>}
        </article>)}</div>
        <header><time dateTime={day}>{dateLabel(day)}</time></header>
      </li>)}</ol>
    </div>
  </section>;
}

function RecordContent({ application, events, saved, remove, reload }) {
  const [editing, setEditing] = useState(null);
  const [editorMode, setEditorMode] = useState('add');
  const [dirty, setDirty] = useState(false);
  const [switchTarget, setSwitchTarget] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  const heading = useRef(null);
  const returnFocus = useRef(null);
  const confirmationRegion = useRef(null);
  const editorRegion = useRef(null);
  useEffect(() => { editorRegion.current?.querySelector('h3')?.focus(); }, [editorMode, editing]);
  const pendingFocus = useRef(null);
  const [focusRevision, setFocusRevision] = useState(0);
  const mutation = useMutation(data => {
    if (confirmation?.kind === 'application') remove();
    else saved(data);
  });
  function switchEditor(mode, event = null) {
    const target = { mode, event };
    if (dirty) { setSwitchTarget(target); return; }
    activateEditor(target);
  }
  function activateEditor(target) {
    setDirty(false);
    setSwitchTarget(null);
    setEditorMode(target.mode);
    setEditing(target.event);
    setConfirmation(null);
  }
  useEffect(() => {
    if (pendingFocus.current) {
      if (confirmation || reloadConfirm) confirmationRegion.current?.querySelector('button')?.focus();
      else if (!editing) {
        if (returnFocus.current?.isConnected) returnFocus.current.focus();
        else heading.current?.focus();
      }
      pendingFocus.current = null;
    }
  }, [editing, confirmation, reloadConfirm, focusRevision]);
  function focusAfter(action) {
    pendingFocus.current = true;
    action();
    setFocusRevision(value => value + 1);
  }
  const askReload = () => focusAfter(() => setReloadConfirm(true));
  return <>
    <h3 ref={heading} tabIndex="-1">{application.company} · {application.title}</h3>
    <div className="current-stage"><strong>当前 · {stageLabel(application.stage, application.stageRound)}</strong>
      <time dateTime={application.stageOn}>{application.stageOn}</time>
      {application.stageOn > today() && <span className="badge">未来日期</span>}
    </div>
    {safeLink(application.sourceUrl) && <a href={safeLink(application.sourceUrl)} target="_blank" rel="noopener noreferrer">查看投递来源</a>}
    <div className="actions editor-navigation" aria-label="投递维护操作">
      <button type="button" aria-pressed={editorMode === 'add'} onClick={() => { if (editorMode !== 'add') switchEditor('add'); }}>新增进展</button>
      <button type="button" aria-pressed={editorMode === 'base'} onClick={() => { if (editorMode !== 'base') switchEditor('base'); }}>编辑基础资料</button>
    </div>
    <History application={application} events={events}
      correct={event => { returnFocus.current = document.activeElement; switchEditor('correct', event); }}
      remove={event => focusAfter(() => { returnFocus.current = document.activeElement; setConfirmation({ kind: 'event', event }); })} />
    {switchTarget && <div className="editor-panel" role="region" aria-label="确认切换编辑">
      <p>切换编辑将丢弃当前未保存的草稿，是否继续？</p>
      <div className="actions"><button type="button" onClick={() => activateEditor(switchTarget)}>放弃草稿并切换</button>
      <button type="button" onClick={() => setSwitchTarget(null)}>保留草稿</button></div>
    </div>}
    <div ref={editorRegion} onChange={() => setDirty(true)} key={editorMode + ':' + (editing?.id ?? '')}>
      {editorMode === 'add' && <ProgressEditor application={application} saved={saved} reload={askReload} />}
      {editorMode === 'correct' && editing && <ProgressEditor application={application} event={editing} saved={saved} reload={askReload} cancel={() => switchEditor('add')} />}
      {editorMode === 'base' && <BaseEditor application={application} saved={saved} reload={askReload} />}
    </div>
    <button className="danger" type="button" onClick={() => focusAfter(() => { returnFocus.current = document.activeElement; setConfirmation({ kind: 'application' }); })}>删除记录</button>
    {confirmation && <div ref={confirmationRegion} className="editor-panel" role="region" aria-label="确认移除">
      {dirty && <p>继续操作将丢弃当前未保存的草稿。</p>}
      <p>{confirmation.kind === 'event' ? '移除这条进展后将重新计算当前状态，确认移除？' : '删除这条投递及其全部历史，确认删除？'}</p>
      <div className="actions"><button type="button" className="danger" disabled={mutation.busy} onClick={() => {
        const path = '/applications/' + byId(application.id);
        if (confirmation.kind === 'event') {
          void mutation.submit(path + '/events/' + byId(confirmation.event.id), 'DELETE', { version: application.version });
        } else {
          void mutation.submit(path, 'DELETE', undefined, { 'If-Match': '"' + application.version + '"' });
        }
      }}>{confirmation.kind === 'event' ? '确认移除' : '确认删除'}</button>
      <button type="button" disabled={mutation.busy} onClick={() => focusAfter(() => setConfirmation(null))}>取消</button></div>
      <MutationError error={mutation.error} reload={askReload} />
    </div>}
    {reloadConfirm && <div ref={confirmationRegion} className="editor-panel" role="region" aria-label="确认重新加载">
      <p>重新加载将替换本地未保存的草稿，是否继续？</p>
      <div className="actions"><button type="button" onClick={reload}>确认重新加载</button><button type="button" onClick={() => focusAfter(() => setReloadConfirm(false))}>保留草稿</button></div>
    </div>}
  </>;
}

export function ApplicationDetail({ id, revision, save, remove }) {
  const resource = useResource('/applications/' + byId(id), revision);
  if (resource.loading) return <p role="status">正在加载投递记录…</p>;
  if (resource.error) return <div role="alert">{resource.error.message}<button onClick={resource.retry}>重试</button></div>;
  if (!resource.data) return null;
  return <RecordContent key={resource.data.application.version + ':' + resource.attempt}
    {...resource.data} saved={save} remove={remove} reload={resource.retry} />;
}

