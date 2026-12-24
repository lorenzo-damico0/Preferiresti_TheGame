// Raccolta dati e classifica globale (Vercel Function, nessuna dipendenza).
// Richiede un database Redis Upstash collegato al progetto: vedi README.
const { createHash, timingSafeEqual } = require('node:crypto');

const DB_URL   = process.env.KV_REST_API_URL   || process.env.UPSTASH_REDIS_REST_URL;
const DB_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const MAX_EVENTS = 50;          // per richiesta
const MAX_LOG    = 1000;        // eventi conservati per giocatore
const RETENTION  = 365 * 86400; // secondi
const UID = /^[0-9a-f-]{36}$/;

async function redis(commands) {
    const r = await fetch(`${DB_URL}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${DB_TOKEN}` },
        body: JSON.stringify(commands),
    });
    if (!r.ok) throw new Error(`Redis ${r.status}`);
    return (await r.json()).map(x => {
        if (x.error) throw new Error(x.error);
        return x.result;
    });
}

const id   = v => Number.isInteger(v) && v > 0 && v < 5000;
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 40;

// Tiene solo i campi previsti; restituisce null se l'evento non è valido.
function clean(e) {
    if (!e || !Number.isFinite(e.t)) return null;
    const ms = Number.isInteger(e.ms) && e.ms >= 0 && e.ms <= 60000 ? e.ms : null;
    switch (e.type) {
        case 'vote':
            return id(e.w) && id(e.l) && e.w !== e.l
                ? { type: 'vote', t: e.t, w: e.w, l: e.l, ms, side: e.side === 'b' ? 'b' : 'a', focus: !!e.focus } : null;
        case 'skip':
            return id(e.a) && id(e.b) ? { type: 'skip', t: e.t, a: e.a, b: e.b, ms } : null;
        case 'save':
            return id(e.id) ? { type: 'save', t: e.t, id: e.id, on: !!e.on } : null;
        case 'reason':
            return id(e.w) && id(e.l) && text(e.v) ? { type: 'reason', t: e.t, w: e.w, l: e.l, v: e.v } : null;
        case 'answer':
            return text(e.q) && text(e.v) ? { type: 'answer', t: e.t, q: e.q, v: e.v } : null;
        case 'session':
            return { type: 'session', t: e.t, device: e.device === 'mobile' ? 'mobile' : 'desktop', rounds: Number.isInteger(e.rounds) ? e.rounds : 0 };
        default:
            return null;
    }
}

function toObject(flat) {
    const out = {};
    for (let i = 0; i < (flat || []).length; i += 2) out[flat[i]] = Number(flat[i + 1]);
    return out;
}

function isAdmin(req) {
    const token = process.env.ADMIN_TOKEN;
    if (!token) return false;
    const hash = s => createHash('sha256').update(s).digest();
    return timingSafeEqual(hash(req.headers.authorization || ''), hash(`Bearer ${token}`));
}

async function exportData(req, res) {
    if (!isAdmin(req)) return res.status(401).json({ error: 'non autorizzato' });
    const [[cursor, uids], feedback] = await redis([
        ['SSCAN', 'uids', String(req.query.cursor || '0'), 'COUNT', 50],
        ['LRANGE', 'feedback', 0, -1],
    ]);
    const logs = uids.length ? await redis(uids.map(u => ['LRANGE', `ev:${u}`, 0, -1])) : [];
    res.status(200).json({
        next: cursor === '0' ? null : cursor,
        players: uids.map((uid, i) => ({ uid, events: logs[i].map(e => JSON.parse(e)) })),
        feedback: feedback.map(f => JSON.parse(f)),
    });
}

async function handlePost(req, res) {
    const body = req.body || {};

    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0];
    const rl = `rl:${createHash('sha256').update(ip).digest('hex').slice(0, 16)}`;
    const [hits] = await redis([['INCR', rl], ['EXPIRE', rl, 60, 'NX']]);
    if (hits > 60) return res.status(429).json({ error: 'troppe richieste' });

    if (typeof body.feedback === 'string') {
        const message = body.feedback.trim().slice(0, 2000);
        if (!message) return res.status(400).json({ error: 'feedback vuoto' });
        await redis([
            ['LPUSH', 'feedback', JSON.stringify({ t: Date.now(), message })],
            ['LTRIM', 'feedback', 0, 1999],
        ]);
        return res.status(200).json({ ok: true });
    }

    if (!UID.test(body.uid || '')) return res.status(400).json({ error: 'uid non valido' });

    if (body.forget) {
        await redis([['DEL', `ev:${body.uid}`], ['SREM', 'uids', body.uid]]);
        return res.status(200).json({ ok: true });
    }

    const events = (Array.isArray(body.events) ? body.events : []).slice(0, MAX_EVENTS).map(clean).filter(Boolean);
    if (events.length) {
        const key = `ev:${body.uid}`;
        const cmds = [
            ['SADD', 'uids', body.uid],
            ['RPUSH', key, ...events.map(e => JSON.stringify(e))],
            ['LTRIM', key, -MAX_LOG, -1],
            ['EXPIRE', key, RETENTION],
        ];
        // Un solo comando per voce, anche se compare più volte nel lotto: il piano gratuito conta i comandi
        const votes = events.filter(e => e.type === 'vote');
        [['wins', 'w'], ['losses', 'l']].forEach(([hash, field]) => {
            const count = {};
            votes.forEach(e => { count[e[field]] = (count[e[field]] || 0) + 1; });
            Object.entries(count).forEach(([item, n]) => cmds.push(['HINCRBY', hash, item, n]));
        });
        await redis(cmds);
    }
    res.status(200).json({ ok: true });
}

module.exports = async (req, res) => {
    if (!DB_URL || !DB_TOKEN) return res.status(503).json({ error: 'database non configurato' });
    try {
        if (req.method === 'POST') return await handlePost(req, res);
        if (req.method !== 'GET')  return res.status(405).json({ error: 'metodo non ammesso' });
        res.setHeader('Cache-Control', 'no-store');
        if (req.query.export) return await exportData(req, res);
        const [w, l, players] = await redis([['HGETALL', 'wins'], ['HGETALL', 'losses'], ['SCARD', 'uids']]);
        const wins = toObject(w), shown = toObject(l);
        Object.entries(wins).forEach(([item, n]) => { shown[item] = (shown[item] || 0) + n; });
        res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=3600');
        res.status(200).json({ wins, shown, players });
    } catch (e) {
        console.error(e);
        res.status(502).json({ error: 'database non raggiungibile' });
    }
};
