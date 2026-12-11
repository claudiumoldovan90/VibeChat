// VibeChat – server
// Dashboard (WebSocket) -> server -> Firebase Cloud Messaging -> telefon Android (vibrații)

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

// ---------- Configurare (variabile de mediu) ----------
const PORT = Number(process.env.PORT || 3000);
const ACCESS_KEY = process.env.ACCESS_KEY || '';               // parola comună dashboard + telefon
const TTL_MS = Number(process.env.FCM_TTL_MS || 120000);       // cât timp încearcă FCM să livreze (implicit 2 min)
const MAX_LETTERS = 8;

if (!ACCESS_KEY) {
  console.warn('[!] ACCESS_KEY nu este setat. Oricine cunoaște adresa poate trimite mesaje. Setează-l în Render > Environment.');
}

// ---------- Firebase ----------
let messaging = null;
try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) {
    const admin = require('firebase-admin');
    const sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    admin.initializeApp({ credential: admin.credential.cert(sa) });
    messaging = admin.messaging();
    console.log('[ok] Firebase inițializat pentru proiectul', sa.project_id);
  } else {
    console.warn('[!] FIREBASE_SERVICE_ACCOUNT lipsește – mesajele nu vor ajunge pe telefon.');
  }
} catch (e) {
  console.error('[x] Nu am putut inițializa Firebase:', e.message);
}

// Canalul (topic) Firebase la care sunt abonate telefoanele. Firebase ține evidența abonaților,
// deci serverul nu trebuie să rețină nimic – restarturile Render nu mai contează.
const TOPIC = (process.env.TOPIC || 'vibechat').trim();
if (!/^[a-zA-Z0-9\-_.~%]{1,900}$/.test(TOPIC)) {
  console.error('[x] TOPIC invalid. Folosește doar litere, cifre și - _ . ~ %');
  process.exit(1);
}

// Istoric în memorie (se pierde la restart – e intenționat simplu)
const history = [];
const HISTORY_MAX = 100;

// ---------- Utilitare ----------
function keyOk(k) {
  if (!ACCESS_KEY) return true;
  const a = Buffer.from(String(k || ''));
  const b = Buffer.from(ACCESS_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// "a, c" / "A C" / "ac" -> "ac"
function normalize(text) {
  return String(text || '').toLowerCase().replace(/[\s,;.\-\/]+/g, '');
}

function isValidAnswer(s) {
  return new RegExp(`^[a-h]{1,${MAX_LETTERS}}$`).test(s);
}

// Descrierea tiparului (doar pentru afișare în dashboard; telefonul îl calculează singur)
function describe(answer) {
  const n = ch => ch.charCodeAt(0) - 96;
  if (answer.length === 1) return `${n(answer)} × scurt`;
  return 'lung 2s → ' + [...answer].map(ch => `${n(ch)} × scurt`).join(' → ');
}

// ---------- HTTP ----------
const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => res.json({ ok: true }));

// Telefonul confirmă că a vibrat
app.post('/api/ack', (req, res) => {
  if (!keyOk(req.get('X-Access-Key'))) return res.status(401).json({ error: 'cheie greșită' });
  const id = String((req.body && req.body.id) || '');
  const msg = history.find(m => m.id === id);
  if (msg) {
    msg.status = 'primit';
    msg.ackAt = Date.now();
    broadcast({ type: 'update', message: msg });
  }
  res.json({ ok: true });
});

const server = http.createServer(app);

// ---------- WebSocket (dashboard) ----------
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === 1 && c.authed) c.send(data);
}

async function sendToPhones(msg) {
  if (!messaging) throw new Error('Firebase nu e configurat pe server');
  await messaging.send({
    topic: TOPIC,
    data: { answer: msg.text, id: msg.id },   // doar "data" => aplicația îl procesează mereu, nativ
    android: { priority: 'high', ttl: TTL_MS },
  });
}

wss.on('connection', (ws) => {
  ws.authed = false;
  const authTimer = setTimeout(() => { if (!ws.authed) ws.close(4001, 'auth timeout'); }, 10000);

  ws.on('message', async (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (m.type === 'auth') {
      if (!keyOk(m.key)) { ws.send(JSON.stringify({ type: 'auth', ok: false })); return ws.close(4003, 'bad key'); }
      ws.authed = true;
      clearTimeout(authTimer);
      ws.send(JSON.stringify({ type: 'auth', ok: true, history, fcm: !!messaging, topic: TOPIC }));
      return;
    }
    if (!ws.authed) return;

    if (m.type === 'ping') return ws.send('{"type":"pong"}');

    if (m.type === 'send') {
      const text = normalize(m.text);
      if (!isValidAnswer(text)) {
        return ws.send(JSON.stringify({ type: 'error', error: `Doar literele a–h (1–${MAX_LETTERS}), ex: "c" sau "ac".` }));
      }
      const msg = { id: crypto.randomUUID(), text, pattern: describe(text), ts: Date.now(), status: 'se trimite' };
      history.push(msg);
      if (history.length > HISTORY_MAX) history.shift();
      broadcast({ type: 'message', message: msg });

      try {
        await sendToPhones(msg);
        if (msg.status !== 'primit') msg.status = 'trimis';
      } catch (e) {
        msg.status = 'eroare: ' + e.message;
      }
      broadcast({ type: 'update', message: msg });
    }
  });

  ws.on('close', () => clearTimeout(authTimer));
});

// Închide conexiunile moarte
setInterval(() => {
  for (const c of wss.clients) {
    if (c.isAlive === false) { c.terminate(); continue; }
    c.isAlive = false;
    c.ping();
  }
}, 30000);
wss.on('connection', ws => { ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; }); });

server.listen(PORT, () => console.log(`VibeChat pornit pe portul ${PORT}`));

module.exports = { normalize, isValidAnswer, describe };
