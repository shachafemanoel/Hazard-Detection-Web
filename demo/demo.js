// Standalone demo: the real detection worker + a mirror of the Firestore rules, no backend.

import { SAMPLES } from './samples/samples.js';

const COLORS = { Pothole: '#f2994a', Crack: '#2dd4bf' };
const MODEL_NAMES = { static: 'YOLO26n', live: 'YOLO12n' };

// ---------- 1. Detection ----------

const worker = new Worker('../js/worker.js');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const el = (id) => document.getElementById(id);

let modelTarget = 'static';
let modelReady = false;
let currentBitmap = null;
let pending = null; // { bitmap, startedAt }

worker.onmessage = ({ data: msg }) => {
    if (msg.type === 'model-loaded') {
        modelReady = true;
        el('stat-model').textContent = MODEL_NAMES[msg.data.target];
        if (currentBitmap) detect(currentBitmap);
    } else if (msg.type === 'status') {
        el('stat-model').textContent = msg.data;
    } else if (msg.type === 'detection-result' && pending) {
        const elapsed = performance.now() - pending.startedAt;
        const done = pending;
        pending = null;
        // A newer image was picked while this one was running: show that one instead.
        if (currentBitmap !== done.bitmap) return detect(currentBitmap);
        draw(done.bitmap, msg.data.detections || []);
        el('stat-time').textContent = `${Math.round(elapsed)} ms`;
    } else if (msg.type === 'error') {
        el('caption').textContent = `Error: ${msg.data}`;
        pending = null;
    }
};

function loadModel(target) {
    modelReady = false;
    modelTarget = target;
    el('stat-model').textContent = 'loading…';
    worker.postMessage({ type: 'load-model', target });
}

async function detect(bitmap) {
    currentBitmap = bitmap;
    if (!modelReady || pending) return;
    // The worker takes ownership of (and closes) the bitmap it receives, so send a copy.
    const copy = await createImageBitmap(bitmap);
    pending = { bitmap, startedAt: performance.now() };
    el('caption').textContent = `Running ${MODEL_NAMES[modelTarget]}…`;
    worker.postMessage({ type: 'detect-static', image: copy }, [copy]);
}

function draw(bitmap, detections) {
    const scale = Math.min(1, 1280 / bitmap.width);
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const line = Math.max(2, canvas.width / 320);
    const fontSize = Math.round(Math.max(14, canvas.width / 45));
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    for (const det of detections) {
        const [x, y, w, h] = det.bbox.map((v) => v * scale);
        const color = COLORS[det.label] || '#4f8cff';
        const text = `${det.label} ${Math.round(det.score * 100)}%`;
        ctx.strokeStyle = color;
        ctx.lineWidth = line;
        ctx.strokeRect(x, y, w, h);
        const tw = ctx.measureText(text).width + 10;
        const th = fontSize + 8;
        ctx.fillStyle = color;
        ctx.fillRect(x - line / 2, Math.max(0, y - th), tw, th);
        ctx.fillStyle = '#0b1020';
        ctx.fillText(text, x + 4, Math.max(th - 6, y - 6));
    }

    el('stat-count').textContent = String(detections.length);
    el('det-list').innerHTML = detections
        .slice()
        .sort((a, b) => b.score - a.score)
        .map((d) => `<li><span style="color:${COLORS[d.label]}">${d.label}</span><span>${(d.score * 100).toFixed(1)}%</span></li>`)
        .join('');
    el('caption').textContent = detections.length
        ? `${detections.length} hazard${detections.length > 1 ? 's' : ''} found by ${MODEL_NAMES[modelTarget]}.`
        : `No hazards above the confidence threshold (${MODEL_NAMES[modelTarget]}).`;
}

async function bitmapFromUrl(url) {
    const blob = await (await fetch(url)).blob();
    return createImageBitmap(blob);
}

function renderSamples() {
    const box = el('samples');
    SAMPLES.forEach((s, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('aria-pressed', 'false');
        btn.innerHTML = `<img src="samples/${s.file}" alt="${s.alt}" loading="lazy" />`;
        btn.addEventListener('click', async () => {
            box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
            btn.setAttribute('aria-pressed', 'true');
            detect(await bitmapFromUrl(`samples/${s.file}`));
        });
        box.appendChild(btn);
        if (i === 0) btn.click();
    });
}

el('file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    el('samples').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    detect(await createImageBitmap(file));
});

document.querySelectorAll('input[name="model"]').forEach((input) =>
    input.addEventListener('change', () => loadModel(input.value)));

loadModel('static');
renderSamples();

// ---------- 2. Access rules ----------
// Mirrors firestore.rules for the demo. Real enforcement happens in Firestore.

const reports = [
    { id: 41, type: 'Pothole', place: 'Maple Ave 14, Demo City', date: '2026-03-02', status: 'new' },
    { id: 42, type: 'Crack', place: 'Harbor Rd 3, Demo City', date: '2026-03-03', status: 'in-progress' },
    { id: 43, type: 'Pothole', place: 'Cedar St 27, Sampleton', date: '2026-03-04', status: 'new' },
    { id: 44, type: 'Crack', place: 'Ridge Way 8, Sampleton', date: '2026-03-05', status: 'fixed' },
];
let counter = 44;
let role = 'user';

const signedIn = () => role !== 'anon';
const isAdmin = () => role === 'admin';

const ACTIONS = [
    {
        label: 'Submit a new report',
        rule: 'reports: create if signed in and the report is valid with status "new"',
        run: () => {
            if (!signedIn()) return false;
            counter += 1;
            reports.unshift({ id: counter, type: 'Pothole', place: 'Willow Ln 5, Demo City', date: '2026-03-06', status: 'new' });
            return true;
        },
    },
    {
        label: 'Submit a report already marked "fixed"',
        rule: 'reports: create requires status == "new"',
        run: () => false,
    },
    {
        label: 'Advance a report\'s status',
        rule: 'reports: update only if isAdmin()',
        run: () => {
            if (!isAdmin()) return false;
            const r = reports.find((x) => x.status !== 'fixed');
            if (r) r.status = r.status === 'new' ? 'in-progress' : 'fixed';
            return true;
        },
    },
    {
        label: 'Delete the oldest report',
        rule: 'reports: delete only if isAdmin()',
        run: () => {
            if (!isAdmin()) return false;
            reports.pop();
            return true;
        },
    },
    {
        label: 'Register with type: "admin"',
        rule: 'users: create only with type == "user"',
        run: () => false,
    },
    {
        label: 'Change my own type to "admin"',
        rule: 'users: update may not touch "type"',
        run: () => false,
    },
    {
        label: 'Reset the report counter to 0',
        rule: 'metadata/reportCounter: count may only grow by exactly 1',
        run: () => false,
    },
];

function renderReports() {
    el('reports').innerHTML = reports
        .map((r) => `<tr><td>${r.id}</td><td style="color:${COLORS[r.type]}">${r.type}</td><td>${r.place}</td>` +
            `<td>${r.date}</td><td><span class="chip ${r.status}">${r.status.replace('-', ' ')}</span></td></tr>`)
        .join('');
}

function log(action, allowed) {
    const line = document.createElement('div');
    line.className = allowed ? 'allow' : 'deny';
    line.textContent = `${allowed ? 'ALLOW' : 'DENY '}  [${role}] ${action.label} (${action.rule})`;
    el('log').prepend(line);
    while (el('log').children.length > 4) el('log').lastChild.remove();
}

ACTIONS.forEach((action) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
        log(action, action.run());
        renderReports();
    });
    el('actions').appendChild(btn);
});

document.querySelectorAll('input[name="role"]').forEach((input) =>
    input.addEventListener('change', () => { role = input.value; }));

renderReports();
