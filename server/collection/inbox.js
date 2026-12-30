import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Inbound bridge contract for email/IM forwarders: one JSON object per line.
// The collector never logs into mailboxes or IM APIs; a bridge writes files here.
export async function readInbox(dir, cursor = {}, limit = 100) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch { throw new Error('INBOX_NOT_FOUND'); }
  const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map(entry => entry.name).sort();
  const state = { ...(cursor.lines ?? {}) };
  const items = []; const errors = [];
  let truncated = false;
  for (const name of files) {
    if (items.length >= limit) { truncated = true; break; }
    const text = await readFile(join(dir, name), 'utf8');
    const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
    const previous = Number.isInteger(state[name]) ? state[name] : 0;
    const start = lines.length >= previous ? previous : 0;
    if (start === 0) state[name] = 0;
    let processed = 0;
    for (const line of lines.slice(start)) {
      if (items.length >= limit) { truncated = true; break; }
      try {
        const item = JSON.parse(line);
        if (!item || typeof item.url !== 'string' || !/^https?:/i.test(item.url)) throw new Error('INVALID_INBOX_LINE');
        items.push(item);
      } catch { errors.push('INVALID_INBOX_LINE'); }
      processed++;
      state[name] = start + processed;
    }
    if (items.length >= limit && start + processed < lines.length) { truncated = true; break; }
  }
  return { items, cursor: { lines: state }, errors, truncated };
}
