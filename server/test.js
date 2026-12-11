// Test rapid: pornește serverul fără Firebase și verifică WebSocket-ul + validarea.
process.env.PORT = '3999';
process.env.ACCESS_KEY = 'test123';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
const assert = require('assert');
const { normalize, isValidAnswer, describe } = require('./server');
const WebSocket = require('ws');

assert.strictEqual(normalize('A, C'), 'ac');
assert.ok(isValidAnswer('c') && isValidAnswer('ac') && !isValidAnswer('ai') && !isValidAnswer(''));
assert.strictEqual(describe('ac'), 'lung 2s → 1 × scurt → 3 × scurt');

setTimeout(() => {
  const bad = new WebSocket('ws://localhost:3999/ws');
  bad.on('open', () => bad.send(JSON.stringify({ type: 'auth', key: 'gresit' })));
  bad.on('close', code => {
    assert.strictEqual(code, 4003);
    const ws = new WebSocket('ws://localhost:3999/ws');
    const got = [];
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', key: 'test123' })));
    ws.on('message', d => {
      const m = JSON.parse(d); got.push(m);
      if (m.type === 'auth') { ws.send(JSON.stringify({ type: 'send', text: 'xz' })); ws.send(JSON.stringify({ type: 'send', text: 'a c' })); }
      if (m.type === 'update') {
        assert.ok(got.some(x => x.type === 'error'));
        assert.strictEqual(m.message.text, 'ac');
        assert.ok(m.message.status.startsWith('eroare')); // fără Firebase
        console.log('OK – toate testele au trecut');
        process.exit(0);
      }
    });
  });
}, 300);
setTimeout(() => { console.error('timeout'); process.exit(1); }, 5000);
