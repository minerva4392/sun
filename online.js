(() => {
  const $ = id => document.getElementById(id);
  const roleNames = { blind: '색깔 제한 해제 담당', mute: '말 없는 매뉴얼 담당', deaf: '듣지 못하는 해결 담당' };
  let ws, role, host = false, connected = false, lastStatus = 'waiting', activeState = null, renderedRound = -1;
  async function loadLeaderboard() {
    const list = $('leaderboardList'); if (!list) return;
    try {
      const response = await fetch('/api/leaderboard', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const { records } = await response.json();
      list.replaceChildren();
      if (!records.length) { const li = document.createElement('li'); li.className = 'leaderboard-empty'; li.textContent = '아직 기록이 없어요. 첫 기록에 도전해 보세요!'; list.append(li); return; }
      records.forEach((record, index) => {
        const li = document.createElement('li'); li.className = 'leaderboard-row';
        const rank = document.createElement('b'); rank.textContent = String(index + 1).padStart(2, '0');
        const team = document.createElement('span'); team.className = 'leaderboard-team'; team.textContent = record.team;
        const time = document.createElement('strong'); time.textContent = `${String(Math.floor(record.seconds / 60)).padStart(2, '0')}:${String(record.seconds % 60).padStart(2, '0')}`;
        const strikes = document.createElement('small'); strikes.textContent = `실수 ${record.strikes}회`;
        li.append(rank, team, time, strikes); list.append(li);
      });
    } catch { list.textContent = '순위표를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'; }
  }
  const send = (type, data = {}) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, ...data })); };
  const status = text => { $('lobbyStatus').textContent = text; };
  function connect(kind) {
    if (connected) return;
    if (!('WebSocket' in window)) { status('이 브라우저는 온라인 연결을 지원하지 않아요.'); return; }
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = location.host || 'localhost:3000';
    ws = new WebSocket(`${protocol}//${host}/api/ws`);
    status('게임 서버에 연결하는 중…');
    ws.onopen = () => send(kind, { code: $('roomCode').value.trim(), name: $('playerName').value.trim(), teamName: $('teamName').value.trim(), role: $('playerRole').value });
    ws.onmessage = event => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'error') { status(msg.message); return; }
      if (msg.type === 'joined') {
        connected = true; role = msg.role; host = msg.host;
        $('roomInfo').hidden = false; $('inviteCode').textContent = msg.code;
        $('overlay').style.display = 'grid'; $('readyBtn').textContent = '규칙 확인 완료';
        document.querySelector('.modal h2').textContent = '플레이어를 기다려요.';
        status(`내 역할: ${roleNames[role]} · 방 코드 ${msg.code}`);
        document.body.dataset.role = role;
        $('startBtn').style.display = 'none'; $('resetBtn').style.display = 'none';
        $('audioBtn').style.display = 'none'; $('replayBtn').style.display = $('passBtn').style.display = 'none';
        if (role === 'deaf') $('audioStatus').textContent = '기기를 음소거하세요. 매뉴얼 규칙과 폭탄 신호를 조합해요.';
        if (role === 'mute') $('audioStatus').textContent = '매뉴얼을 읽고 아래 버튼으로 규칙을 무음 전달하세요.';
        if (role === 'blind') $('audioStatus').textContent = '색 대신 번호 지시를 확인하고 폭탄 버튼을 직접 누르세요.';
        configureRole();
        return;
      }
      if (msg.type === 'state') renderState(msg);
      if (msg.type === 'team-message' && role === 'deaf') { $('message').textContent = `매뉴얼 전달 › ${msg.text}`; $('message').classList.remove('empty'); }
      if (msg.type === 'guide' && role === 'blind') { $('deafHint').style.display = 'block'; $('deafHint').textContent = `해결 담당의 지시 › ${msg.text}`; $('operatorNote').textContent = '지시받은 번호의 폭탄 버튼을 누르세요.'; }
    };
    ws.onclose = () => { connected = false; status('연결이 종료됐어요. 서버를 실행하고 http://localhost:3000 에서 참가해 주세요.'); };
    ws.onerror = () => status('게임 서버에 연결할 수 없어요. 서버를 실행한 뒤 http://localhost:3000 으로 접속해 주세요.');
  }
  function configureRole() {
    document.querySelector('.arena .controls').style.display = 'none';
    if (role === 'blind') {
      $('question').style.display = $('subhint').style.display = 'none';
      $('deafHint').style.display = 'block'; $('deafHint').textContent = '해결 담당의 번호 지시를 기다리세요.';
      document.querySelector('.msg-head').style.display = $('message').style.display = $('messageButtons').style.display = 'none';
      $('choices').style.display = 'flex';
      $('operatorNote').textContent = '매뉴얼은 보이지 않아요. 해결 담당이 알려준 번호만 눌러 주세요.';
      const bindChoices = () => $('choices').querySelectorAll('[data-index]').forEach(b => b.onclick = e => { e.stopPropagation(); send('answer', { choice: Number(b.dataset.index) }); });
      bindChoices();
      const observer = new MutationObserver(bindChoices); observer.observe($('choices'), { childList: true });
    } else if (role === 'mute') {
      $('question').style.display = 'block'; $('question').textContent = '매뉴얼을 불러오는 중…'; $('subhint').style.display = $('deafHint').style.display = 'none';
      $('choices').style.display = 'none'; $('messageButtons').style.display = 'grid';
      $('messageButtons').innerHTML = '<button class="msg-btn" id="sendManual" disabled>규칙을 해결 담당에게 전달</button>';
      $('operatorNote').textContent = '매 라운드 바뀌는 매뉴얼을 읽고 전달해야 작전이 진행돼요.';
      $('sendManual').onclick = () => { if (activeState && activeState.manual && !activeState.manualSent) send('message'); };
    } else {
      $('choices').style.display = 'none'; $('question').style.display = 'none';
      $('subhint').style.display = $('deafHint').style.display = 'block'; $('messageButtons').style.display = 'grid';
      $('subhint').textContent = '매뉴얼과 폭탄 신호를 대조해 번호를 계산하세요.';
      $('deafHint').textContent = '폭탄 신호를 불러오는 중…';
      $('operatorNote').textContent = '매뉴얼 규칙을 받은 뒤 계산한 번호를 색깔 제한 담당에게 알려주세요.';
      $('messageButtons').innerHTML = [1,2,3].map(n => '<button class="msg-btn" data-guide="' + (n - 1) + '" disabled>' + n + '번이라고 지시</button>').join('');
      $('messageButtons').querySelectorAll('[data-guide]').forEach(b => b.onclick = () => {
        if (!activeState || !activeState.manualReceived) return;
        const choice = Number(b.dataset.guide);
        $('message').textContent = '지시 전달 › ' + (choice + 1) + '번 버튼'; $('message').classList.remove('empty');
        send('guide', { choice });
      });
    }
  }
  function renderState(s) {
    activeState = s;
    $('inviteCode').textContent = s.code;
    const players = $('playerList'); players.replaceChildren();
    s.players.forEach((p, i) => {
      if (i) players.append(document.createElement('br'));
      const line = document.createElement('span');
      line.textContent = (p.connected ? '● ' : '○ ') + p.name + ' · ' + roleNames[p.role] + (p.role === s.hostRole ? ' · 방장' : '');
      players.append(line);
    });
    const count = s.players.length;
    host = s.isHost;
    $('onlineStart').disabled = !host || count !== 3 || s.status === 'playing';
    $('onlineStart').textContent = s.status === 'playing' ? '게임 진행 중' : count === 3 ? (host ? '게임 시작' : '방장이 시작하기를 기다리는 중') : count + '/3명 접속 · 플레이어 대기 중';
    $('timer').textContent = String(Math.floor(s.timeLeft / 60)).padStart(2, '0') + ':' + String(s.timeLeft % 60).padStart(2, '0');
    $('timer').className = 'timer' + (s.timeLeft <= 20 ? ' danger' : s.timeLeft <= 45 ? ' warn' : '');
    for (let i = 1; i <= 3; i++) $('s' + i).classList.toggle('hit', i <= s.strikes);
    if (s.status === 'playing') {
      $('overlay').style.display = 'none';
      if (renderedRound !== s.round) {
        renderedRound = s.round;
        $('round').textContent = 'MODULE 0' + (s.round + 1) + ' / 03';
        $('message').textContent = role === 'deaf' ? '매뉴얼 담당이 규칙을 전달하기를 기다리세요.' : role === 'blind' ? '해결 담당의 번호 지시를 기다리세요.' : '이번 라운드 매뉴얼을 확인하고 전달하세요.';
        $('message').classList.add('empty');
        $('deafHint').textContent = role === 'blind' ? '해결 담당의 번호 지시를 기다리세요.' : '';
        if (role === 'blind' && lastStatus !== 'playing' && 'speechSynthesis' in window) {
          const u = new SpeechSynthesisUtterance('작전 시작. 해결 담당의 번호 지시를 기다리세요.'); u.lang = 'ko-KR'; speechSynthesis.speak(u);
        }
      }
      if (role === 'mute') {
        $('question').style.display = 'block';
        $('question').textContent = s.manual || '매뉴얼 규칙을 불러오는 중…';
        const button = $('sendManual');
        if (button) button.disabled = !s.manual || s.manualSent;
        $('operatorNote').textContent = s.manualSent ? '규칙을 전달했어요. 다음 라운드를 기다리세요.' : '규칙을 읽고 해결 담당에게 전달하세요.';
      }
      if (role === 'deaf') {
        const signal = s.signal;
        $('deafHint').textContent = signal ? '폭탄 신호 › 색 ' + signal.color + ' · 기호 ' + signal.symbol + ' · 점멸 ' + signal.pattern : '폭탄 신호를 불러오는 중…';
        $('messageButtons').querySelectorAll('[data-guide]').forEach(b => { b.disabled = !s.manualReceived; });
        if (!s.manualReceived && renderedRound === s.round) {
          $('message').textContent = '말 없는 매뉴얼 담당의 규칙 전달을 기다리세요.';
          $('message').classList.add('empty');
        }
      }
      if (role === 'blind' && !s.hasGuide) {
        $('deafHint').textContent = '해결 담당의 번호 지시를 기다리세요.';
        $('operatorNote').textContent = '매뉴얼은 보이지 않아요. 전달받은 번호만 누르세요.';
      }
    }
    if (s.status === 'won' || s.status === 'failed') {
      $('overlay').style.display = 'none'; $('question').style.display = 'block';
      $('question').innerHTML = s.status === 'won' ? '<em>폭탄 해제 성공!</em> 세 명이 임무를 완수했어요.' : '<em>작전 실패</em> 팀원과 다시 도전해 보세요.';
      $('deafHint').style.display = role === 'deaf' ? 'block' : 'none';
      $('message').textContent = s.status === 'won' ? 'MISSION COMPLETE · 함께 해냈어요!' : 'MISSION FAILED · 방장이 다시 시작할 수 있어요.';
      $('onlineStart').textContent = '방장이 새 게임을 시작할 수 있어요';
      if (s.status === 'won' && lastStatus !== 'won') loadLeaderboard();
    }
    if (s.status === 'paused') { $('overlay').style.display = 'grid'; status('플레이어 연결이 끊겨 작전을 멈췄어요. 다시 참가하면 이어갈 수 있어요.'); }
    if (s.status === 'waiting') { $('overlay').style.display = 'grid'; status('내 역할: ' + roleNames[role] + ' · 방 코드 ' + s.code + ' · ' + count + '/3명'); }
    lastStatus = s.status;
  }  $('createRoom').onclick = () => connect('create');
  $('refreshLeaderboard').onclick = loadLeaderboard;
  $('joinRoom').onclick = () => connect('join');
  $('onlineStart').onclick = () => send('start');
  $('readyBtn').onclick = () => { document.querySelector('.modal p').textContent = '색깔 제한 담당이 폭탄을 누릅니다. 말 없는 담당은 매뉴얼 규칙을 무음 전달하고, 듣지 못하는 담당은 폭탄 신호와 규칙을 풀어 번호를 시각적으로 알려줍니다.'; status('세 명 모두 다른 컴퓨터에서 같은 방 코드로 접속하면 됩니다.'); };
  $('copyInvite').onclick = async () => {
    let base = location.protocol === 'file:' ? 'http://localhost:3000/' : location.href;
    if (location.hostname === 'localhost' || location.protocol === 'file:') {
      try {
        const host = location.host || 'localhost:3000';
        const info = await fetch(`${location.protocol === 'https:' ? 'https:' : 'http:'}//${host}/network-addresses`).then(r => r.json());
        if (info.addresses?.length) base = `http://${info.addresses[0]}:3000/`;
      } catch { /* The room code below still works when a link cannot be generated. */ }
    }
    const url = new URL(base); url.searchParams.set('room', $('inviteCode').textContent);
    try { await navigator.clipboard.writeText(url.toString()); status(`같은 Wi-Fi 초대 링크를 복사했어요. 다른 역할을 선택하고 참가하세요.`); }
    catch { status(`초대 주소 ${url.toString()} · 코드 ${$('inviteCode').textContent}를 팀원에게 알려주세요.`); }
  };
  $('roomCode').inputMode = 'numeric';
  $('roomCode').pattern = '[0-9]{5}';
  $('roomCode').placeholder = '5자리 숫자 코드';
  $('roomCode').addEventListener('input', () => { $('roomCode').value = $('roomCode').value.replace(/\D/g, '').slice(0, 5); });
  const room = new URLSearchParams(location.search).get('room'); if (room) $('roomCode').value = room.replace(/\D/g, '').slice(0, 5);
  loadLeaderboard();
  setInterval(() => { if (document.visibilityState === 'visible') loadLeaderboard(); }, 20000);
})();
