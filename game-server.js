const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, randomInt } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { Redis } = require('@upstash/redis');

const root = __dirname;
const port = Number(process.env.PORT || 3000);
const colors = ['빨강', '파랑', '초록'];
const symbols = ['별', '원', '삼각형'];
const patterns = ['고정', '느리게 점멸', '빠르게 점멸'];
const features = [
  { key: 'color', label: '색', subject: '색이', values: colors },
  { key: 'symbol', label: '기호', subject: '기호가', values: symbols },
  { key: 'pattern', label: '점멸 방식', subject: '점멸 방식이', values: patterns }
];
const gestures = [
  { icon: '✊', name: '주먹' },
  { icon: '☝️', name: '검지' },
  { icon: '✌️', name: 'V자' }
];
function makeModule(level = 1) {
  const signal = { color: colors[randomInt(colors.length)], symbol: symbols[randomInt(symbols.length)], pattern: patterns[randomInt(patterns.length)] };
  const targetFeature = features[randomInt(features.length)];
  const correctValue = signal[targetFeature.key];
  const correct = { key: targetFeature.key, value: correctValue, action: randomInt(3), correct: true };
  const cards = [correct];
  const manualCount = Math.min(3 + Math.max(0, level - 1), 7);
  const seen = new Set([`${correct.key}:${correct.value}`]);
  while (cards.length < manualCount) {
    const feature = features[randomInt(features.length)];
    const wrongValues = feature.values.filter(value => value !== signal[feature.key]);
    const value = wrongValues[randomInt(wrongValues.length)];
    const signature = `${feature.key}:${value}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    cards.push({ key: feature.key, value, action: randomInt(3), correct: false });
  }
  for (let i = cards.length - 1; i > 0; i--) { const j = randomInt(i + 1); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return {
    signal,
    answer: correct.action,
    correctManual: cards.findIndex(card => card.correct),
    manuals: cards.map((card, index) => ({
      id: index,
      text: `표시의 ${features.find(feature => feature.key === card.key).subject} ${card.value}이면 ${card.action + 1}번 버튼을 누른다.`,
      action: card.action
    })),
    clue: `표시 색: ${signal.color}　기호: ${signal.symbol}　점멸: ${signal.pattern}`
  };
}
function makeModules(level = 1) { return Array.from({ length: 3 }, () => makeModule(level)); }
function levelTimeLimit(level) { return Math.max(45, 120 - (level - 1) * 10); }
function beginLevel(room, level) {
  room.level = level;
  room.round = 0;
  room.timeLeft = levelTimeLimit(level);
  room.strikes = 0;
  room.status = 'playing';
  room.startedAt = Date.now();
  room.endsAt = room.startedAt + room.timeLeft * 1000;
  room.runId = randomUUID();
  room.score = null;
  room.scoreSaved = true;
  room.modules = makeModules(level);
  room.events = [];
  room.cluesSent = [];
  room.manualSelectedRound = -1;
  room.selectedAction = null;
  room.gestureSentRound = -1;
  room.gestureAction = null;
}
const localRooms = new Map();
const localScores = [];
const redis = process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN
  ? new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN })
  : null;
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const server = http.createServer((req, res) => {
  const requestUrl = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(requestUrl.pathname);
  if (pathname === '/api/leaderboard' && req.method === 'GET') {
    const levelValue = Number(requestUrl.searchParams.get('level'));
    const level = Number.isInteger(levelValue) && levelValue > 0 ? levelValue : null;
    const runId = requestUrl.searchParams.get('runId');
    readLeaderboard(level).then(allRecords => {
      const found = runId ? allRecords.findIndex(record => record.runId === runId) : -1;
      const rank = found < 0 ? null : found + 1;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ records: allRecords.slice(0, 10), rank }));
    })
      .catch(error => { console.error('Leaderboard read failed:', error.message); res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error: '순위표를 불러오지 못했어요.' })); });
    return;
  }
  if (pathname === '/network-addresses') {
    const addresses = Object.values(os.networkInterfaces()).flat().filter(x => x && x.family === 'IPv4' && !x.internal).map(x => x.address);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ addresses })); return;
  }
  const file = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html')) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
  });
});
const wss = new WebSocketServer({ server, path: '/api/ws', perMessageDeflate: false, maxPayload: 2048 });

function key(code) { return `bomb-room:${code}`; }
function send(ws, type, data = {}) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, ...data })); }
function decodeRoom(value) { return typeof value === 'string' ? JSON.parse(value) : value; }
function cleanTeamName(value, fallback = '해오름제 팀') { return String(value || fallback).replace(/[<>\x00-\x1f\x7f]/g, '').trim().slice(0, 24) || fallback; }
function sortScores(records) { return records.sort((a, b) => (b.level || 1) - (a.level || 1) || a.seconds - b.seconds || a.strikes - b.strikes || a.playedAt.localeCompare(b.playedAt)); }
async function readLeaderboard(level = null) {
  if (!redis) return sortScores([...localScores]).filter(record => level == null || (record.level || 1) === level);
  const values = await redis.lrange('bomb-leaderboard', 0, 199);
  return sortScores(values.map(value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } }).filter(x => x && typeof x.team === 'string' && Number.isFinite(x.seconds) && Number.isFinite(x.strikes)))
    .filter(record => level == null || (record.level || 1) === level);
}
async function saveScore(record) {
  if (!redis) { if (!localScores.some(item => item.runId === record.runId)) localScores.push(record); return; }
  const script = "local saved=redis.call('SET',KEYS[1],'1','NX','EX',ARGV[2]); if not saved then return 0 end; redis.call('LPUSH',KEYS[2],ARGV[1]); redis.call('LTRIM',KEYS[2],0,199); return 1";
  await redis.eval(script, [`bomb-score-once:${record.runId}`, 'bomb-leaderboard'], [JSON.stringify(record), '31536000']);
}
async function persistRoomScore(room) {
  if (room.status !== 'won' || room.scoreSaved || !room.score) return;
  await saveScore(room.score);
  await updateRoom(room.code, current => { if (current.score?.runId === room.score.runId) current.scoreSaved = true; });
}
async function getRoom(code) {
  return redis ? decodeRoom(await redis.get(key(code))) : localRooms.get(code) || null;
}
async function putRoom(room) {
  if (redis) await redis.set(key(room.code), JSON.stringify(room), { ex: 86400 });
  else localRooms.set(room.code, room);
}
async function createRoom(room) {
  if (!redis) { if (localRooms.has(room.code)) return false; localRooms.set(room.code, room); return true; }
  return (await redis.set(key(room.code), JSON.stringify(room), { nx: true, ex: 86400 })) === 'OK';
}
async function updateRoom(code, update) {
  if (!redis) {
    const room = localRooms.get(code);
    if (!room) return { error: '방 코드를 찾을 수 없어요.' };
    const result = update(room);
    await putRoom(room);
    return { room, result };
  }
  const lockKey = `bomb-room-lock:${code}`;
  const token = randomUUID();
  let locked = false;
  for (let attempt = 0; attempt < 25; attempt++) {
    if (await redis.set(lockKey, token, { nx: true, ex: 10 }) === 'OK') { locked = true; break; }
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  if (!locked) return { error: '방 상태를 갱신하고 있어요. 다시 눌러 주세요.' };
  try {
    const room = await getRoom(code);
    if (!room) return { error: '방 코드를 찾을 수 없어요.' };
    const result = update(room);
    await putRoom(room);
    return { room, result };
  } finally {
    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [lockKey], [token]);
  }
}
function publicState(room, playerId) {
  const timeLeft = room.status === 'playing' ? Math.max(0, Math.ceil((room.endsAt - Date.now()) / 1000)) : room.timeLeft;
  const player = room.players.find(p => p.id === playerId);
  const module = room.modules?.[room.round];
  return {
    code: room.code, players: room.players.map(p => ({ name: p.name, role: p.role, connected: p.connected })),
    host: room.host, hostRole: room.players.find(p => p.id === room.host)?.role, isHost: room.host === playerId, started: room.status === 'playing', round: room.round,
    level: room.level || 1, timeLeft, strikes: room.strikes, status: room.status,
    elapsedSeconds: room.score?.seconds ?? null, runId: room.score?.runId || room.runId,
    ...(player?.role === 'mute' && module ? {
      manuals: module.manuals.map(({ id, text }) => ({ id, text })),
      cluesReady: room.cluesSent?.length === 3,
      manualSelected: room.manualSelectedRound === room.round,
      gestureSent: room.gestureSentRound === room.round
    } : {}),
    ...(player?.role === 'deaf' && module ? { signal: module.signal, cluesSent: room.cluesSent || [] } : {}),
    ...(player?.role === 'blind' && module ? {
      signal: { symbol: module.signal.symbol, pattern: module.signal.pattern },
      hasGesture: room.gestureSentRound === room.round
    } : {})
  };
}
function addEvent(room, event) {
  room.eventId = (room.eventId || 0) + 1;
  room.events.push({ id: room.eventId, ...event });
  if (room.events.length > 20) room.events.splice(0, room.events.length - 20);
}
function broadcast(room) {
  for (const ws of wss.clients) {
    if (ws.readyState !== WebSocket.OPEN || ws.roomCode !== room.code) continue;
    send(ws, 'state', publicState(room, ws.id));
    const cursor = ws.eventCursor ?? room.eventId;
    for (const event of room.events) {
      if (event.id > cursor && event.target === ws.role) {
        const { id, target, ...payload } = event;
        send(ws, event.type, payload);
      }
    }
    ws.eventCursor = room.eventId;
  }
}
function makeCode() { return String(randomInt(10000, 100000)); }
async function remove(ws) {
  if (!ws.roomCode) return;
  const code = ws.roomCode; ws.roomCode = null;
  const result = await updateRoom(code, room => {
    room.players = room.players.filter(p => p.id !== ws.id);
    if (!room.players.length) return 'empty';
    if (room.host === ws.id) room.host = room.players[0].id;
    if (room.status === 'playing') { room.status = 'paused'; room.endsAt = null; }
    return 'updated';
  });
  if (!result.room || result.result === 'empty') {
    if (redis) await redis.del(key(code)); else localRooms.delete(code);
    return;
  }
  broadcast(result.room);
}
async function syncConnectedRooms() {
  const codes = new Set([...wss.clients].filter(ws => ws.roomCode).map(ws => ws.roomCode));
  for (const code of codes) {
    let room = await getRoom(code);
    if (!room) continue;
    if (room.status === 'playing' && room.endsAt <= Date.now()) {
      await updateRoom(code, current => { if (current.status === 'playing' && current.endsAt <= Date.now()) { current.status = 'failed'; current.timeLeft = 0; current.endsAt = null; } });
      room = await getRoom(code);
    }
    if (room?.status === 'won' && !room.scoreSaved) { try { await persistRoomScore(room); room = await getRoom(code); } catch (error) { console.error('Leaderboard save failed:', error.message); } }
    if (room) broadcast(room);
  }
}
wss.on('connection', ws => {
  ws.id = randomUUID();
  ws.on('message', async raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'create') {
      if (ws.roomCode) return;
      const role = ['blind', 'mute', 'deaf'].includes(msg.role) ? msg.role : '';
      const name = String(msg.name || '').trim().slice(0, 18);
      if (!role || !name) { send(ws, 'error', { message: '이름과 역할을 입력해 주세요.' }); return; }
      let room, created = false;
      for (let attempt = 0; attempt < 5 && !created; attempt++) {
        const code = makeCode();
        room = { code, teamName: cleanTeamName(msg.teamName, `${name} 팀`), players: [{ id: ws.id, name, role, connected: true }], host: ws.id, status: 'waiting', level: 1, round: 0, timeLeft: 120, endsAt: null, strikes: 0, eventId: 0, events: [] };
        created = await createRoom(room);
      }
      if (!created) { send(ws, 'error', { message: '방을 만들지 못했어요. 다시 시도해 주세요.' }); return; }
      ws.roomCode = room.code; ws.name = name; ws.role = role; ws.eventCursor = room.eventId;
      send(ws, 'joined', { code: room.code, role, host: true }); broadcast(room); return;
    }
    if (msg.type === 'join') {
      if (ws.roomCode) return;
      const code = String(msg.code || '').replace(/\D/g, '').slice(0, 5);
      const role = ['blind', 'mute', 'deaf'].includes(msg.role) ? msg.role : '';
      const name = String(msg.name || '').trim().slice(0, 18);
      if (code.length !== 5) { send(ws, 'error', { message: '방 코드는 5자리 숫자예요.' }); return; }
      if (!role || !name) { send(ws, 'error', { message: '이름과 역할을 입력해 주세요.' }); return; }
      const result = await updateRoom(code, room => {
        if (room.players.length >= 3) return '방이 가득 찼어요.';
        if (room.players.some(p => p.role === role)) return '그 역할은 이미 선택됐어요.';
        if (room.status === 'playing') return '게임이 이미 시작됐어요.';
        room.players.push({ id: ws.id, name, role, connected: true });
        return 'joined';
      });
      if (result.error || typeof result.result === 'string' && result.result !== 'joined') { send(ws, 'error', { message: result.error || result.result }); return; }
      ws.roomCode = code; ws.name = name; ws.role = role; ws.eventCursor = result.room.eventId;
      send(ws, 'joined', { code, role, host: result.room.host === ws.id }); broadcast(result.room); return;
    }
    if (!ws.roomCode) return;
    const code = ws.roomCode;
    const result = await updateRoom(code, room => {
      const player = room.players.find(p => p.id === ws.id);
      if (!player) return 'not-player';
      if (msg.type === 'start') {
        if (room.host !== ws.id) return 'only-host';
        if (room.players.length !== 3) return 'need-three';
        if (room.status === 'playing') return 'already-playing';
        beginLevel(room, room.level || 1); return 'updated';
      }
      if (msg.type === 'next-level') {
        if (room.host !== ws.id) return 'only-host';
        if (room.status !== 'won') return 'level-not-cleared';
        if (room.players.length !== 3) return 'need-three';
        beginLevel(room, (room.level || 1) + 1); return 'updated';
      }
      if (msg.type === 'describe' && player.role === 'deaf' && room.status === 'playing') {
        const field = features.find(item => item.key === msg.field);
        if (!field || room.cluesSent.includes(field.key)) return 'ignored';
        const description = String(msg.text || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120);
        if (!description) return 'empty-description';
        room.cluesSent.push(field.key);
        addEvent(room, { type: 'bomb-description', target: 'mute', text: `폭탄 설명 · ${player.name}: ${description}`, field: field.key });
        return 'updated';
      }
      if (msg.type === 'select-manual' && player.role === 'mute' && room.status === 'playing') {
        if (room.cluesSent.length < 3) return 'need-clues';
        if (room.manualSelectedRound === room.round) return 'manual-already-selected';
        const selected = Number(msg.index);
        if (![0, 1, 2].includes(selected)) return 'ignored';
        const module = room.modules[room.round];
        if (selected !== module.correctManual) {
          room.strikes++;
          addEvent(room, { type: 'manual-result', target: 'mute', text: '그 설명서는 폭탄 신호와 맞지 않아요. 다시 확인해 주세요.' });
          if (room.strikes >= 3) { room.status = 'failed'; room.timeLeft = Math.max(0, Math.ceil((room.endsAt - Date.now()) / 1000)); room.endsAt = null; }
          return 'updated';
        }
        room.manualSelectedRound = room.round;
        room.selectedAction = module.manuals[selected].action;
        addEvent(room, { type: 'manual-result', target: 'mute', text: '맞는 매뉴얼입니다. 이제 해당 번호의 손짓을 보내세요.' });
        return 'updated';
      }
      if (msg.type === 'gesture' && player.role === 'mute' && room.status === 'playing') {
        const choice = Number(msg.choice);
        if (room.manualSelectedRound !== room.round) return 'need-manual-selection';
        if (![0, 1, 2].includes(choice)) return 'ignored';
        room.gestureSentRound = room.round;
        room.gestureAction = choice;
        addEvent(room, { type: 'gesture', target: 'blind', icon: gestures[choice].icon });
        return 'updated';
      }
      if (msg.type === 'gesture-feedback' && player.role === 'blind' && room.status === 'playing') {
        if (room.gestureSentRound !== room.round) return 'need-gesture';
        if (msg.feedback === 'repeat') {
          room.gestureSentRound = -1;
          room.gestureAction = null;
          addEvent(room, { type: 'gesture-feedback', target: 'mute', text: '해제 담당이 손짓을 다시 요청했어요. 손짓을 다시 보내 주세요.' });
          return 'updated';
        }
        if (msg.feedback === 'understood') {
          addEvent(room, { type: 'gesture-feedback', target: 'mute', text: '해제 담당이 손짓을 확인했어요.' });
          return 'updated';
        }
        return 'ignored';
      }
      if (msg.type === 'answer' && player.role === 'blind' && room.status === 'playing') {
        const choice = Number(msg.choice);
        if (![0, 1, 2].includes(choice)) return 'ignored';
        if (room.gestureSentRound !== room.round) return 'need-gesture';
        if (room.endsAt <= Date.now()) { room.status = 'failed'; room.timeLeft = 0; room.endsAt = null; return 'updated'; }
        if (choice === room.gestureAction && choice === room.modules[room.round].answer) {
          room.round++;
          room.cluesSent = []; room.manualSelectedRound = -1; room.selectedAction = null; room.gestureSentRound = -1; room.gestureAction = null;
          if (room.round >= room.modules.length) { room.status = 'won'; room.endsAt = null; room.score = { runId: room.runId, team: room.teamName || '해오름제 팀', level: room.level || 1, seconds: Math.max(1, Math.floor((Date.now() - room.startedAt) / 1000)), strikes: room.strikes, playedAt: new Date().toISOString() }; room.scoreSaved = false; }
        } else {
          room.strikes++;
          room.cluesSent = []; room.manualSelectedRound = -1; room.selectedAction = null; room.gestureSentRound = -1; room.gestureAction = null;
          if (room.strikes >= 3) { room.status = 'failed'; room.timeLeft = Math.max(0, Math.ceil((room.endsAt - Date.now()) / 1000)); room.endsAt = null; }
        }
        return 'updated';
      }
      return 'ignored';
    });
    if (result.result === 'only-host') { send(ws, 'error', { message: '방장만 게임을 시작할 수 있어요.' }); return; }
    if (result.result === 'need-three') { send(ws, 'error', { message: '세 역할이 모두 참가해야 시작할 수 있어요.' }); return; }
    if (result.result === 'level-not-cleared') { send(ws, 'error', { message: '현재 레벨을 먼저 클리어해야 해요.' }); return; }
    if (result.result === 'need-clues') { send(ws, 'error', { message: '폭탄 설명 세 가지를 모두 전달받은 뒤 매뉴얼을 고르세요.' }); return; }
    if (result.result === 'empty-description') { send(ws, 'error', { message: '폭탄 특징을 입력해 주세요.' }); return; }
    if (result.result === 'need-manual-selection') { send(ws, 'error', { message: '먼저 맞는 매뉴얼을 선택해야 해요.' }); return; }
    if (result.result === 'need-gesture') { send(ws, 'error', { message: '매뉴얼 담당의 손짓을 기다려 주세요.' }); return; }
    if (result.room) { if (result.room.status === 'won' && !result.room.scoreSaved) { try { await persistRoomScore(result.room); result.room = await getRoom(code); } catch (error) { console.error('Leaderboard save failed:', error.message); } } broadcast(result.room); }
  });
  ws.on('close', () => { remove(ws).catch(() => {}); });
  ws.on('error', () => { remove(ws).catch(() => {}); });
});
setInterval(() => { syncConnectedRooms().catch(error => console.error('Room sync failed:', error.message)); }, 1000);

if (require.main === module) server.listen(port, '0.0.0.0', () => console.log(`Countdown Club listening on ${port}${redis ? ' with Redis room sync' : ''}`));
module.exports = server;
