// Relay for Pain relief timer.
// ntfy.sh blocks publishing from web pages, and it can't cancel a scheduled message, so this Worker keeps
// each device's upcoming reminders itself (in KV) and a once-a-minute cron sends the ones that are due to ntfy.sh.
// POST { topic, items:[{ seq, at (unix s), title, message, priority, tags }] } replaces that topic's whole schedule.
// An item with now:true is sent straight away (test button).
// POST /sync { space, recs:[{ id, k:'d'|'p', u, del?, data? }], set:{ name:{ u, v } } } merges a device's history into the
// shared copy for that sync code (newest change wins per record) and returns the merged copy.
// 'null' is the app opened straight from its file on the PC (file:// pages have no web address)
const ALLOWED = ['https://simon-jordan-dev.github.io', 'http://localhost:8765', 'null'];
const TOPIC = /^ptimer-[a-z0-9]{16,40}$/, SEQ = /^[a-z0-9-]{1,40}$/;

const clean = it => ({ seq: String(it.seq), title: String(it.title || '').slice(0, 120), message: String(it.message || '').slice(0, 500),
  priority: Math.min(5, Math.max(1, +it.priority || 3)), tags: (Array.isArray(it.tags) ? it.tags : []).slice(0, 3).map(String) });
const send = (topic, it) => fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ topic, sequence_id: it.seq, title: it.title, message: it.message, priority: it.priority, tags: it.tags }) });
const SPACE = /^[A-Z0-9]{16}$/, RID = /^[A-Za-z0-9._-]{1,64}$/, SETTINGS = ['sleep', 'phone', 'para', 'course', 'nsaid'];
function cleanData(k, d) {
  if (!d || !['para', 'ibu', 'aul', 'amox', 'drops', 'pain'].includes(d.drug) || !Number.isFinite(+d.t) || !Number.isFinite(+d.mg)) return null;
  const out = { id: String(d.id), drug: d.drug, t: +d.t, mg: +d.mg };
  if (k === 'd' && typeof d.food === 'boolean') out.food = d.food;
  return out;
}
function cleanSetting(name, v) {
  if (name === 'sleep') return /^\d\d:\d\d$/.test(v?.from) && /^\d\d:\d\d$/.test(v?.to) ? { from: v.from, to: v.to } : null;
  if (name === 'phone') return v && typeof v.on === 'boolean' && (v.topic === '' || TOPIC.test(v.topic || '')) ? { on: v.on, topic: v.topic } : null;
  if (name === 'course') {
    if (v?.off === true) return { off: true };
    const total = +v?.total, left = +v?.left, at = +v?.at;
    return Number.isInteger(total) && total > 0 && total <= 500 && Number.isInteger(left) && left >= 0 && left <= total && Number.isFinite(at) ? (v.check === true ? { total, left, at, check: true } : { total, left, at }) : null;
  }
  if (name === 'para') return v && (v.tabs === 1 || v.tabs === 2) ? { tabs: v.tabs } : null;
  if (name === 'nsaid') return v && (v.id === 'aul' || v.id === 'ibu') ? { id: v.id } : null;
  return null;
}
async function sync(env, body) {
  const space = String(body?.space || '');
  if (!SPACE.test(space) || !Array.isArray(body.recs) || body.recs.length > 3000) return [400, { error: 'bad request' }];
  const key = 'sync:' + space, cur = JSON.parse(await env.SCHED.get(key) || '{"recs":{},"set":{}}');
  let changed = false;
  for (const r of body.recs) {
    const id = String(r?.id || ''), u = +r?.u;
    if (!RID.test(id) || !['d', 'p'].includes(r.k) || !Number.isFinite(u)) continue;
    const old = cur.recs[id];
    if (old && old.u >= u) continue;
    if (r.del) cur.recs[id] = { k: r.k, u, del: true };
    else { const data = cleanData(r.k, r.data); if (!data || data.id !== id) continue; cur.recs[id] = { k: r.k, u, data }; }
    changed = true;
  }
  for (const name of SETTINGS) {
    const s = body.set?.[name], v = s && cleanSetting(name, s.v);
    if (v && Number.isFinite(+s.u) && (!cur.set[name] || +s.u > cur.set[name].u)) { cur.set[name] = { u: +s.u, v }; changed = true; }
  }
  const now = Date.now();
  // Devices that use this space: when each last synced and which app version it runs
  const dev = body.dev;
  if (dev && RID.test(String(dev.id || ''))) {
    cur.dev = cur.dev || {};
    cur.dev[dev.id] = { name: String(dev.name || 'Device').slice(0, 24), ver: +dev.ver || 0, last: now };
    for (const [id, d] of Object.entries(cur.dev)) if (d.last < now - 30 * 864e5) delete cur.dev[id];
    changed = true;
  }
  // forget deletions after 30 days and doses after 90
  for (const [id, r] of Object.entries(cur.recs))
    if ((r.del && r.u < now - 30 * 864e5) || (!r.del && r.data.t < now - 90 * 864e5)) { delete cur.recs[id]; changed = true; }
  if (changed) await env.SCHED.put(key, JSON.stringify(cur));
  return [200, cur];
}
// Pairing numbers: 8 digits that stand for a sync space for 10 minutes, usable once
async function pair(env, body) {
  if (SPACE.test(String(body?.make || ''))) {
    const digits = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e8).padStart(8, '0');
    await env.SCHED.put('pair:' + digits, body.make, { expirationTtl: 600 });
    return [200, { pair: digits, ttl: 600 }];
  }
  const digits = String(body?.pair || '');
  if (!/^\d{8}$/.test(digits)) return [400, { error: 'bad request' }];
  const space = await env.SCHED.get('pair:' + digits);
  if (!space) return [404, { error: 'not found' }];
  await env.SCHED.delete('pair:' + digits);
  return [200, { space }];
}
const load = async env => JSON.parse(await env.SCHED.get('sched') || '{}');

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '', ok = ALLOWED.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': origin === 'null' ? '*' : ok ? origin : ALLOWED[0], 'Access-Control-Allow-Methods': 'POST, OPTIONS',
                   'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST' || !ok) return reply(403, { error: 'forbidden' });
    let body; try { body = await req.json(); } catch { return reply(400, { error: 'bad json' }); }
    const path = new URL(req.url).pathname;
    if (path === '/sync') return reply(...await sync(env, body));
    if (path === '/pair') return reply(...await pair(env, body));
    const { topic, items } = body || {};
    if (!TOPIC.test(topic || '') || !Array.isArray(items) || items.length > 30 || items.some(it => !SEQ.test(String(it?.seq || ''))))
      return reply(400, { error: 'bad request' });
    const now = Math.floor(Date.now() / 1000), sent = [];
    for (const it of items.filter(it => it.now)) sent.push((await send(topic, clean(it))).status);
    const upcoming = items.filter(it => !it.now && +it.at > now && +it.at < now + 7 * 86400).map(it => ({ ...clean(it), at: Math.floor(+it.at) }));
    if (items.some(it => !it.now) || !items.length) {
      const sched = await load(env);
      if (upcoming.length) sched[topic] = upcoming; else delete sched[topic];
      await env.SCHED.put('sched', JSON.stringify(sched));
    }
    return reply(200, { scheduled: upcoming.length, sent });
  },

  async scheduled(_event, env) {
    const sched = await load(env), now = Math.floor(Date.now() / 1000) + 20;   // send anything due within ~20 s
    let changed = false;
    for (const [topic, items] of Object.entries(sched)) {
      const due = items.filter(it => it.at <= now);
      if (!due.length) continue;
      for (const it of due) if (it.at > now - 3600) await send(topic, it);   // skip anything over an hour stale
      sched[topic] = items.filter(it => it.at > now); changed = true;
      if (!sched[topic].length) delete sched[topic];
    }
    if (changed) await env.SCHED.put('sched', JSON.stringify(sched));
  },
};
