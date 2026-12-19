// Relay for Pain relief timer.
// ntfy.sh blocks publishing from web pages, and it can't cancel a scheduled message, so this Worker keeps
// each device's upcoming reminders itself (in KV) and a once-a-minute cron sends the ones that are due to ntfy.sh.
// POST { topic, items:[{ seq, at (unix s), title, message, priority, tags }] } replaces that topic's whole schedule.
// An item with now:true is sent straight away (test button).
const ALLOWED = ['https://simon-jordan-dev.github.io', 'http://localhost:8765'];
const TOPIC = /^ptimer-[a-z0-9]{16,40}$/, SEQ = /^[a-z0-9-]{1,40}$/;

const clean = it => ({ seq: String(it.seq), title: String(it.title || '').slice(0, 120), message: String(it.message || '').slice(0, 500),
  priority: Math.min(5, Math.max(1, +it.priority || 3)), tags: (Array.isArray(it.tags) ? it.tags : []).slice(0, 3).map(String) });
const send = (topic, it) => fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ topic, sequence_id: it.seq, title: it.title, message: it.message, priority: it.priority, tags: it.tags }) });
const load = async env => JSON.parse(await env.SCHED.get('sched') || '{}');

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '', ok = ALLOWED.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': ok ? origin : ALLOWED[0], 'Access-Control-Allow-Methods': 'POST, OPTIONS',
                   'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST' || !ok) return reply(403, { error: 'forbidden' });
    let body; try { body = await req.json(); } catch { return reply(400, { error: 'bad json' }); }
    const { topic, items } = body || {};
    if (!TOPIC.test(topic || '') || !Array.isArray(items) || items.length > 12 || items.some(it => !SEQ.test(String(it?.seq || ''))))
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
