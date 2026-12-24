// ── STATISTICHE ────────────────────────────────────────────────
// Due livelli: un diario locale (sempre attivo, alimenta il profilo) e
// l'invio al server, che parte solo se l'utente ha dato il consenso.
const Stats = (() => {
    const API = '/api/stats';
    const MIN_VOTES = 5;   // sotto questa soglia le percentuali globali non si mostrano
    const MIN_LOG   = 5;   // confronti minimi per descrivere lo stile

    const REASONS = ['Mi serve', 'Mi piace', 'Conviene', 'Istinto'];
    const QUESTIONS = [
        { q: 'eta',      label: 'Quanti anni hai?',            options: ['18 – 24', '25 – 34', '35 – 44', '45+'] },
        { q: 'stile',    label: 'Con i soldi sei più…',        options: ['Formica', 'Equilibrato', 'Cicala'] },
        { q: 'lavoro',   label: 'Cosa fai nella vita?',        options: ['Studio', 'Lavoro', 'Cerco lavoro', 'Altro'] },
        { q: 'casa',     label: 'Con chi vivi?',               options: ['Genitori', 'Coinquilini', 'Partner / famiglia', 'Da solo/a'] },
        { q: 'extra',    label: '500 € inaspettati. Che fai?', options: ['Risparmio', 'Viaggio', 'Shopping', 'Casa'] },
        { q: 'zona',     label: 'Da dove giochi?',             options: ['Nord', 'Centro', 'Sud', 'Isole', 'Estero'] },
        { q: 'scoperta', label: 'Come ci hai trovato?',        options: ['Amici', 'Social', 'Ricerca', 'Altro'] },
    ];

    const read = (key, fallback) => {
        try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (e) { return fallback; }
    };
    const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} };

    let log     = read('bf_log_v1', []);       // { t, w, l, ms }
    let reasons = read('bf_reasons_v1', {});   // { motivo: n }
    let answers = read('bf_answers_v1', {});   // { domanda: risposta | null se saltata }
    let consent = read('bf_consent_v1', null); // null = mai chiesto
    let uid     = read('bf_uid_v1', null);
    let queue   = read('bf_queue_v1', []);

    let global = null;      // { wins, shown, players } oppure null se non disponibile
    let shownAt = 0;
    let inFlight = null;

    // ── Rete ──────────────────────────────────────────────────
    const post = body => fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
    });

    async function loadGlobal() {
        try {
            const r = await fetch(API);
            global = r.ok ? await r.json() : null;
        } catch (e) { global = null; }
        return global;
    }

    function track(type, data = {}) {
        if (consent !== true) return;
        queue.push({ type, t: Date.now(), ...data });
        queue = queue.slice(-500);
        write('bf_queue_v1', queue);
        if (queue.length >= 10) flush();
    }

    function flush() {
        if (inFlight || consent !== true || !queue.length) return inFlight;
        const batch = queue.slice(0, 50);
        inFlight = post({ uid, events: batch })
            .then(r => {
                // 400: lotto non recuperabile, inutile riprovarlo all'infinito
                if (!r.ok && r.status !== 400) return;
                queue = queue.filter(e => !batch.includes(e));
                write('bf_queue_v1', queue);
            })
            .catch(() => {})
            .finally(() => { inFlight = null; });
        return inFlight;
    }

    // Cancella dal server i dati di un uid; se fallisce si riprova al prossimo avvio.
    async function forgetPending() {
        const pending = read('bf_forget_v1', []);
        const left = [];
        for (const old of pending) {
            try { if (!(await post({ uid: old, forget: true })).ok) left.push(old); }
            catch (e) { left.push(old); }
        }
        write('bf_forget_v1', left);
        return left.length === 0;
    }

    async function forget() {
        queue = [];
        write('bf_queue_v1', queue);
        if (!uid) return true;
        write('bf_forget_v1', [...read('bf_forget_v1', []), uid]);
        uid = null;
        write('bf_uid_v1', uid);
        await inFlight;
        return forgetPending();
    }

    function trackSession() {
        track('session', { device: matchMedia('(pointer: coarse)').matches ? 'mobile' : 'desktop', rounds: state.rounds });
    }

    function startSharing() {
        uid = crypto.randomUUID();
        write('bf_uid_v1', uid);
        trackSession();
        Object.entries(answers).forEach(([q, v]) => { if (v) track('answer', { q, v }); });
    }

    async function setConsent(value) {
        consent = value;
        write('bf_consent_v1', consent);
        renderConsent();
        if (value) { startSharing(); showToast('Grazie! 💙'); return; }
        const hadData = !!uid;
        const done = await forget();
        if (hadData) showToast(done ? 'Condivisione disattivata, dati cancellati' : 'Disattivata — cancellerò i dati appena online');
    }

    async function init() {
        document.getElementById('consent-yes').addEventListener('click', () => setConsent(true));
        document.getElementById('consent-no').addEventListener('click', () => setConsent(false));
        document.getElementById('share-toggle').addEventListener('click', () => setConsent(consent !== true));
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) { interrupt(); flush(); }
        });
        if (consent === true) trackSession();
        await forgetPending();
    }

    // ── Eventi di gioco ───────────────────────────────────────
    function pairShown() {
        const visible = !document.getElementById('screen-2').classList.contains('hidden-screen');
        shownAt = visible ? performance.now() : 0;
    }
    function interrupt() { shownAt = 0; }   // tempo non affidabile: la coppia non viene cronometrata
    function elapsed() {
        const ms = Math.round(performance.now() - shownAt);
        return shownAt && ms <= 60000 ? ms : null;
    }

    function vote(w, l, side, focus) {
        const ms = elapsed();
        log.push({ t: Date.now(), w: w.id, l: l.id, ms });
        log = log.slice(-1000);
        write('bf_log_v1', log);
        track('vote', { w: w.id, l: l.id, ms, side, focus });
    }

    function skip(a, b) { track('skip', { a: a.id, b: b.id, ms: elapsed() }); }
    function save(id, on) { track('save', { id, on }); }

    function setAge(age) {
        if (!age || answers.eta === age) return;
        answers.eta = age;
        write('bf_answers_v1', answers);
        track('answer', { q: 'eta', v: age });
    }

    // ── Micro-domande (una ogni 5 confronti, ignorabili; sfasate dai toast dei traguardi) ──────
    function hideAsk() {
        document.getElementById('ask').classList.add('hidden');
        document.getElementById('round-dots').classList.remove('hidden');
    }

    function showAsk(label, options, onPick, onSkip) {
        const box = document.getElementById('ask');
        document.getElementById('ask-label').textContent = label;
        const list = document.getElementById('ask-options');
        list.innerHTML = '';
        options.forEach(opt => {
            const b = document.createElement('button');
            b.className = 'chip';
            b.textContent = opt;
            b.onclick = () => { onPick(opt); hideAsk(); };
            list.appendChild(b);
        });
        document.getElementById('ask-skip').onclick = () => { onSkip?.(); hideAsk(); };
        document.getElementById('round-dots').classList.add('hidden');
        box.classList.remove('hidden');
    }

    function maybeAsk(winner, loser) {
        hideAsk();
        if (state.rounds % 5 !== 3) return;
        // Le domande sulla persona servono solo a chi condivide i dati
        const next = consent === true && state.rounds % 10 === 8 && QUESTIONS.find(x => !(x.q in answers));
        if (next) {
            const answer = v => { answers[next.q] = v; write('bf_answers_v1', answers); };
            showAsk(next.label, next.options, v => { answer(v); track('answer', { q: next.q, v }); }, () => answer(null));
        } else {
            showAsk(`Perché «${winner.nome}»?`, REASONS, v => {
                reasons[v] = (reasons[v] || 0) + 1;
                write('bf_reasons_v1', reasons);
                track('reason', { w: winner.id, l: loser.id, v });
            });
        }
    }

    // ── Dati globali ──────────────────────────────────────────
    const shown = id => global?.shown[id] || 0;
    // Quota di confronti vinti, null se i voti sono pochi
    const winRate = id => shown(id) >= MIN_VOTES ? (global.wins[id] || 0) / shown(id) : null;
    // Punteggio su scala Elo; i 5+5 voti fittizi evitano che una voce con 1 voto domini
    function globalScore(id) {
        const p = ((global?.wins[id] || 0) + 5) / (shown(id) + 10);
        return Math.round(1000 + 400 * Math.log10(p / (1 - p)));
    }

    // ── Riepilogo personale ───────────────────────────────────
    const median = xs => {
        if (!xs.length) return null;
        const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    };
    const secs = ms => (ms / 1000).toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' s';
    const item = id => SPESE.find(s => s.id === id);

    function summary() {
        const timed = log.filter(e => e.ms !== null);
        const days = [...Array(7)].map((_, i) => {
            const d = new Date();
            d.setDate(d.getDate() - 6 + i);
            return {
                label: i === 6 ? 'oggi' : d.toLocaleDateString('it-IT', { weekday: 'short' }),
                n: log.filter(e => new Date(e.t).toDateString() === d.toDateString()).length,
            };
        });
        const byCat = CATEGORIE.map(c => ({
            label: c.nome,
            v: median(timed.filter(e => item(e.w)?.categoria === c.id).map(e => e.ms)),
        })).filter(c => c.v !== null);
        const rated = log.map(e => [winRate(e.w), winRate(e.l)]).filter(([w, l]) => w !== null && l !== null && w !== l);
        return {
            median: median(timed.map(e => e.ms)),
            timed: timed.length,
            days, byCat,
            hardest: timed.reduce((m, e) => !m || e.ms > m.ms ? e : m, null),
            agree: rated.length >= MIN_LOG ? Math.round(100 * rated.filter(([w, l]) => w > l).length / rated.length) : null,
            reasons: Object.entries(reasons).map(([label, v]) => ({ label, v })).sort((a, b) => b.v - a.v),
        };
    }

    function bars(title, rows, format) {
        const max = Math.max(...rows.map(r => r.v));
        return `<div><p class="stat-title">${title}</p>${rows.map(r => `
            <div class="stat-row">
                <span class="stat-label">${r.label}</span>
                <span class="stat-track"><i style="width:${Math.max(3, 100 * r.v / max)}%"></i></span>
                <span class="stat-value">${format(r.v)}</span>
            </div>`).join('')}</div>`;
    }

    function render() {
        const s = summary();
        document.getElementById('stat-time').textContent = s.median === null ? '—' : secs(s.median);
        const box = document.getElementById('insights');
        if (s.timed < MIN_LOG) {
            const n = MIN_LOG - s.timed;
            box.innerHTML = `<p class="text-xs text-gray-500 text-center">Ancora ${n} ${n === 1 ? 'confronto' : 'confronti'} per scoprire il tuo stile.</p>`;
            return;
        }
        const [icon, name, desc] = s.median < 2500 ? ['⚡', 'Istintivo', 'Decidi di pancia, senza pensarci troppo.']
            : s.median < 5000 ? ['⚖️', 'Equilibrato', 'Ci pensi il giusto, poi scegli.']
            : ['🔍', 'Riflessivo', 'Pesi bene ogni spesa prima di scegliere.'];
        const maxDay = Math.max(1, ...s.days.map(d => d.n));
        const hard = s.hardest, hw = item(hard.w), hl = item(hard.l);
        box.innerHTML = `
            <div class="flex items-center gap-3">
                <span class="text-2xl">${icon}</span>
                <div><p class="font-display text-xl text-ink leading-tight">${name}</p><p class="text-xs text-gray-500">${desc}</p></div>
            </div>
            ${s.agree !== null ? `<div><p class="stat-title">In sintonia con gli altri</p>
                <p class="text-xs text-gray-500"><strong class="font-display text-xl text-ink font-normal">${s.agree}%</strong> delle volte scegli l'opzione più amata.</p></div>` : ''}
            <div><p class="stat-title">Ultimi 7 giorni</p>
                <div class="stat-days">${s.days.map(d => `
                    <div><span>${d.n || ''}</span><i style="height:${d.n ? Math.max(4, 40 * d.n / maxDay) : 1}px" class="${d.n ? '' : 'empty'}"></i><small>${d.label}</small></div>`).join('')}
                </div></div>
            ${bars('Quanto ci pensi', s.byCat, secs)}
            ${s.reasons.length ? bars('Perché scegli', s.reasons, v => v) : ''}
            ${hw && hl ? `<div><p class="stat-title">La scelta più sofferta</p>
                <p class="text-xs text-gray-500"><strong class="text-ink">${hw.nome}</strong> invece di ${hl.nome} · ${secs(hard.ms)}</p></div>` : ''}`;
    }

    // Il consenso si chiede solo se c'è davvero un server che raccoglie
    function renderConsent() {
        document.getElementById('consent-card').classList.toggle('hidden', !(global && consent === null));
        document.getElementById('share-row').classList.toggle('hidden', !global && consent !== true);
        document.getElementById('share-toggle').setAttribute('aria-checked', String(consent === true));
    }

    async function reset() {
        log = []; reasons = {}; answers = {};
        ['bf_log_v1', 'bf_reasons_v1', 'bf_answers_v1'].forEach(k => localStorage.removeItem(k));
        const done = await forget();
        if (consent === true) startSharing();   // nuovo id, scollegato dal precedente
        return done;
    }

    async function sendFeedback(message) {
        try { return (await post({ feedback: message })).ok; } catch (e) { return false; }
    }

    return {
        init, loadGlobal, renderConsent, render, reset, sendFeedback, setAge,
        pairShown, interrupt, vote, skip, save, maybeAsk, hideAsk,
        winRate, globalScore, shown,
        get global() { return global; },
    };
})();
