// HR Comms Hub — shared data API for Netlify.
// Everything is stored in Netlify Blobs on this same site, so the hub needs no outside services.
// One blob per collection ({rev, docs}), plus a small "revs" blob the browser polls to spot changes.
// File attachments (commsFiles) are stored one blob per file and fetched only when opened.
import { getStore } from '@netlify/blobs';
import SEED_CONV from './seed-conv.mjs';
import SEED_MEMO from './seed-memo.mjs';

const FILE_COLS = new Set(['commsFiles']);
const CAPS = { activity: 300 };               // keep only the newest N docs in noisy collections
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const newRev = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const okName = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(s);

export function store() { return getStore({ name: 'hr-comms-hub', consistency: 'strong' }); }

async function readJSON(st, key) {
  if (typeof st.getWithMetadata === 'function') {
    const r = await st.getWithMetadata(key, { type: 'json' });
    return r ? { data: r.data, etag: r.etag } : { data: null, etag: null };
  }
  return { data: await st.get(key, { type: 'json' }), etag: null };
}
// write only if nobody else changed it since we read it (retry on conflict)
async function writeJSON(st, key, value, etag) {
  try {
    const opts = etag ? { onlyIfMatch: etag } : { onlyIfNew: true };
    const r = await st.setJSON(key, value, opts);
    if (r && r.modified === false) return false;
    return true;
  } catch (e) {
    // older library without conditional writes: plain write
    if (/onlyIf/i.test(String(e && e.message))) { await st.setJSON(key, value); return true; }
    throw e;
  }
}
async function mutate(st, key, fn, empty) {
  for (let i = 0; i < 8; i++) {
    const { data, etag } = await readJSON(st, key);
    const next = fn(data ? structuredClone(data) : structuredClone(empty));
    if (await writeJSON(st, key, next, etag)) return next;
    await new Promise(r => setTimeout(r, 40 + Math.random() * 120));
  }
  throw new Error('Too many people saving at once — please try again.');
}
function capDocs(col, docs) {
  const cap = CAPS[col]; const ids = Object.keys(docs);
  if (!cap || ids.length <= cap) return docs;
  ids.sort((a, b) => ((docs[b].at || docs[b].createdAt || 0) - (docs[a].at || docs[a].createdAt || 0)));
  const keep = {}; ids.slice(0, cap).forEach(id => { keep[id] = docs[id]; }); return keep;
}
function deepMerge(base, patch) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && v.__delete__ === true) delete out[k];
    else out[k] = v;
  }
  return out;
}

/* One-time carry-over for the Mohegan Minute: the 11.3 Bi-Weekly Report + November 2026 Events & Promotions memo.
   Runs once (marker blob), and only fills what's empty — anything uploaded on the site is never overwritten. */
async function seedOnce(st) {
  const MARK = 'seeded/mm-2026-11';
  if ((await readJSON(st, MARK)).data) return;
  const changed = {};
  const conv = (await readJSON(st, 'col/conv')).data;
  if (!conv || !conv.docs || !conv.docs.schedule) {
    const rev = newRev();
    await mutate(st, 'col/conv', cur => { cur.docs = cur.docs || {}; if (!cur.docs.schedule) cur.docs.schedule = SEED_CONV; cur.rev = rev; return cur; }, { rev: '', docs: {} });
    changed.conv = rev;
  }
  const mm = (await readJSON(st, 'col/mminfo')).data;
  if (!mm || !Object.values(mm.docs || {}).some(d => d && d.kind === 'memo')) {
    const rev = newRev();
    await mutate(st, 'col/mminfo', cur => { cur.docs = cur.docs || {}; cur.docs['memo-' + SEED_MEMO.month] = SEED_MEMO; cur.rev = rev; return cur; }, { rev: '', docs: {} });
    changed.mminfo = rev;
  }
  if (Object.keys(changed).length) await mutate(st, 'revs', cur => Object.assign(cur, changed), {});
  await st.setJSON(MARK, { at: Date.now() });
}

/* Mohegan Sun "Schedule of Events" (mohegansun.com) → msevents/schedule, for the Minute's Concerts, Entertainment & Events section.
   Their site has no CORS, so the browser can't read it directly — this server fetches it (every 6 hours) and stores a trimmed copy. */
const MS_FEED = 'https://mohegansun.com/bin/mohegan/servlet/eventsearch?brandName=mohegansun';
export async function refreshMsEvents(st) {
  const r = await fetch(MS_FEED, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (HR Comms Hub schedule reader)' }, signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('mohegansun.com answered ' + r.status);
  const j = await r.json(), byId = {}, out = [];
  (j.events || []).forEach(e => { byId[e.id] = e; });
  const today = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  (j.eventInstances || []).forEach(i => {
    const e = byId[i.eventRef]; if (!e || !i.start) return;
    const s = i.allDay ? '' : String(i.start).slice(11, 16), last = String(i.end || i.start).slice(0, 10);
    const d = new Date(String(i.start).slice(0, 10) + 'T12:00:00Z'); let n = 0;
    do { const ymd = d.toISOString().slice(0, 10);
      if (ymd >= today) out.push({ d: ymd, s, t: e.title || e.artist || '', loc: e.location || '', type: e.displayType || '', cat: e.category || '', url: e.url || '' });
      d.setUTCDate(d.getUTCDate() + 1);
    } while (d.toISOString().slice(0, 10) <= last && ++n < 14);
  });
  out.sort((a, b) => (a.d + a.s).localeCompare(b.d + b.s));
  const rev = newRev();
  await mutate(st, 'col/msevents', cur => { cur.docs = cur.docs || {}; cur.docs.schedule = { at: Date.now(), source: 'mohegansun.com/events-and-promotions/schedule-of-events.html', events: out }; cur.rev = rev; return cur; }, { rev: '', docs: {} });
  await mutate(st, 'revs', cur => Object.assign(cur, { msevents: rev }), {});
  return out.length;
}
// called from the page's regular check-in: refresh when the copy is over 6 hours old (at most one try per 20 minutes)
async function msEventsIfStale(st) {
  const cur = (await readJSON(st, 'col/msevents')).data, at = cur && cur.docs && cur.docs.schedule && cur.docs.schedule.at;
  if (at && Date.now() - at < 6 * 3600e3) return;
  const tried = (await readJSON(st, 'msevents/try')).data;
  if (tried && Date.now() - tried.at < 20 * 60e3) return;
  await st.setJSON('msevents/try', { at: Date.now() });
  await refreshMsEvents(st);
}

export default async (req) => {
  const pass = process.env.TEAM_PASSCODE || '';
  if (!pass) return json({ error: 'TEAM_PASSCODE is not set in Netlify → Site configuration → Environment variables.' }, 500);
  if ((req.headers.get('x-team-key') || '') !== pass) return json({ error: 'unauthorized' }, 401);

  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/(\.netlify\/functions\/api|api)\/?/, '').split('/').filter(Boolean);
  const st = store();

  try {
    // GET /api/revs → which collections changed
    if (req.method === 'GET' && parts[0] === 'revs') {
      try { await seedOnce(st); } catch (e) {}
      const { data } = await readJSON(st, 'revs');
      return json({ revs: data || {} });
    }
    // GET /api/col/<name> → all docs of a collection
    if (req.method === 'GET' && parts[0] === 'col' && okName(parts[1]) && !FILE_COLS.has(parts[1])) {
      const { data } = await readJSON(st, 'col/' + parts[1]);
      return json(data || { rev: '', docs: {} });
    }
    // GET /api/doc/<col>/<id> → one document (used for file attachments)
    if (req.method === 'GET' && parts[0] === 'doc' && okName(parts[1]) && okName(parts[2])) {
      if (FILE_COLS.has(parts[1])) { const { data } = await readJSON(st, `file/${parts[1]}/${parts[2]}`); return json({ exists: !!data, data: data || null }); }
      const { data } = await readJSON(st, 'col/' + parts[1]);
      const d = data && data.docs && data.docs[parts[2]];
      return json({ exists: !!d, data: d || null });
    }
    // POST /api/write {ops:[{op:'set'|'update'|'delete', path:'col/id', data}]}
    if (req.method === 'POST' && parts[0] === 'write') {
      const { ops } = await req.json();
      if (!Array.isArray(ops) || !ops.length || ops.length > 200) return json({ error: 'bad ops' }, 400);
      const byCol = {};
      for (const o of ops) {
        const [col, id] = String(o.path || '').split('/');
        if (!okName(col) || !okName(id) || !['set', 'update', 'delete', 'create'].includes(o.op)) return json({ error: 'bad op ' + o.path }, 400);
        (byCol[col] = byCol[col] || []).push({ ...o, col, id });
      }
      const changed = {}; const created = [], skipped = [];
      for (const [col, list] of Object.entries(byCol)) {
        if (FILE_COLS.has(col)) {
          for (const o of list) {
            if (o.op === 'delete') await st.delete(`file/${col}/${o.id}`);
            else if (o.op === 'create') { const { data: ex } = await readJSON(st, `file/${col}/${o.id}`); if (ex) { skipped.push(o.path); continue; } await st.setJSON(`file/${col}/${o.id}`, o.data || {}); created.push(o.path); }
            else await st.setJSON(`file/${col}/${o.id}`, o.data || {});
          }
          continue;
        }
        const rev = newRev();
        await mutate(st, 'col/' + col, cur => {
          cur.docs = cur.docs || {};
          for (const o of list) {
            if (o.op === 'delete') delete cur.docs[o.id];
            else if (o.op === 'create') { if (cur.docs[o.id]) { if (!skipped.includes(o.path)) skipped.push(o.path); } else { cur.docs[o.id] = o.data || {}; if (!created.includes(o.path)) created.push(o.path); } }   // never overwrite (used by the Gmail import)
            else if (o.op === 'set') cur.docs[o.id] = o.data || {};
            else cur.docs[o.id] = deepMerge(cur.docs[o.id], o.data);
          }
          cur.docs = capDocs(col, cur.docs); cur.rev = rev; return cur;
        }, { rev: '', docs: {} });
        changed[col] = rev;
      }
      const revs = Object.keys(changed).length ? await mutate(st, 'revs', cur => Object.assign(cur, changed), {}) : (await readJSON(st, 'revs')).data || {};
      return json({ ok: true, revs, created, skipped });
    }
    // POST /api/import {collections:{name:{id:data}}} → replace everything with a backup
    if (req.method === 'POST' && parts[0] === 'import') {
      const { collections } = await req.json();
      if (!collections || typeof collections !== 'object') return json({ error: 'bad backup' }, 400);
      const revs = {}; let count = 0;
      for (const [col, docs] of Object.entries(collections)) {
        if (!okName(col) || !docs || typeof docs !== 'object') continue;
        if (FILE_COLS.has(col)) { for (const [id, d] of Object.entries(docs)) if (okName(id)) { await st.setJSON(`file/${col}/${id}`, d); count++; } continue; }
        const clean = {}; for (const [id, d] of Object.entries(docs)) if (okName(id) && d && typeof d === 'object') { clean[id] = d; count++; }
        const rev = newRev(); await st.setJSON('col/' + col, { rev, docs: capDocs(col, clean) }); revs[col] = rev;
      }
      await mutate(st, 'revs', cur => Object.assign(cur, revs), {});
      return json({ ok: true, count });
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 500);
  }
};

export const config = { path: ['/api/*'] };
