import { useEffect, useState } from 'react';

export async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const response = await fetch('/api/v1' + path, {
    method, signal, credentials: 'same-origin',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data;
  const error = new Error(data?.error?.message || '暂时无法连接服务，请稍后重试。');
  Object.assign(error, { status: response.status, code: data?.error?.code, fields: data?.error?.fields });
  throw error;
}

export function useResource(path, revision = 0) {
  const [snapshot, setSnapshot] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request(path, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setSnapshot({ path, revision, attempt, data }); },
      error => { if (!controller.signal.aborted) setSnapshot({ path, revision, attempt, error }); }
    );
    return () => controller.abort();
  }, [path, revision, attempt]);
  const current = snapshot?.path === path && snapshot?.revision === revision && snapshot?.attempt === attempt;
  return { ...current ? snapshot : {}, loading: !!path && !current, retry: () => setAttempt(value => value + 1) };
}

export const stages = {
  applied: '已投递', assessment: '笔试或测评', interview: '面试',
  offer: 'Offer', rejected: '未通过', withdrawn: '已撤回'
};
export const stageLabel = (stage, round) => ['assessment', 'interview'].includes(stage) && round
  ? (stage === 'interview' ? '面试' : '笔试') + '第' + round + '轮' : stages[stage];
export const jobStates = { open: '招聘开放', closed: '已截止', upcoming: '未开始', unknown: '时间待确认' };
const timeZone = 'Asia/Shanghai';
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(new Date());
export const dateLabel = value => value?.length === 10 ? value : value ? new Intl.DateTimeFormat('zh-CN', {
  timeZone, dateStyle: 'medium', timeStyle: 'short'
}).format(new Date(value)) : '时间待确认';
export const byId = encodeURIComponent;
export function safeLink(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
