(() => {
  const $ = id => document.getElementById(id);
  const roleNames = { blind: '색약 해제 담당', mute: '무음 매뉴얼 담당', deaf: '폭탄 관찰 담당' };
  let ws, role, host = false, connected = false, lastStatus = 'waiting', activeState = null, renderedRound = -1, renderedRunId = null;
  function formatTime(seconds) { return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0'); }
  function renderRecords(list, records) {
    list.replaceChildren();
    if (!records.length) { const li = document.createElement('li'); li.className = 'leaderboard-empty'; li.textContent = '아직 이 레벨의 기록이 없어요.'; list.append(li); return; }
    records.forEach((record, index) => {
      const li = document.createElement('li'); li.className = 'leaderboard-row';
      const rank = document.createElement('b'); rank.textContent = String(index + 1).padStart(2, '0');
      const team = document.createElement('span'); team.className = 'leaderboard-team'; team.textContent = 'LV ' + (record.level || 1) + ' · ' + record.team;
      const time = document.createElement('strong'); time.textContent = formatTime(record.seconds);
      const strikes = document.createElement('small'); strikes.textContent = '실수 ' + record.strikes + '회';
      li.append(rank, team, time, strikes); list.append(li);
    });
  }
  async function loadLeaderboard() {
    const list = $('leaderboardList'); if (!list) return;
    try {
      const response = await fetch('/api/leaderboard', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const { records } = await response.json(); renderRecords(list, records);
    } catch { list.textContent = '순위표를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'; }
  }
  async function showClear(s) {
    $('clearOverlay').hidden = false;
    $('clearedLevel').textContent = 'LEVEL ' + String(s.level).padStart(2, '0') + ' CLEAR';
    $('clearTime').textContent = formatTime(s.elapsedSeconds || 0);
    const canAdvance = s.isHost && s.players.length === 3;
    $('nextLevelBtn').disabled = !canAdvance;
    $('nextLevelBtn').textContent = canAdvance ? '다음 레벨 도전' : s.isHost ? '세 명이 모이면 계속할 수 있어요' : '방장이 다음 레벨을 시작해요';
    $('nextLevelInfo').textContent = '레벨이 오를수록 매뉴얼 선택지가 늘고 제한 시간이 줄어요.';
    $('clearRank').textContent = '순위를 불러오는 중…';
    const list = $('clearLeaderboard');
    try {
      const query = new URLSearchParams({ level: String(s.level), runId: s.runId || '' });
      const response = await fetch('/api/leaderboard?' + query.toString(), { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const { records, rank } = await response.json();
      $('clearRank').textContent = rank ? '이번 기록 · ' + rank + '위' : '순위 기록이 아직 반영되지 않았어요.';
      renderRecords(list, records);
      loadLeaderboard();
    } catch {
      $('clearRank').textContent = '순위를 불러오지 못했어요.';
      list.textContent = '잠시 후 다시 확인해 주세요.';
    }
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
        if (role === 'deaf') $('audioStatus').textContent = '폭탄의 색, 기호, 점멸 특징을 말 없는 담당에게 하나씩 전달하세요.';
        if (role === 'mute') $('audioStatus').textContent = '정답 매뉴얼을 찾고 손짓으로 알려 주세요. 해제 담당은 확인하거나 다시 손짓을 요청할 수 있어요.';
        if (role === 'blind') $('audioStatus').textContent = '색 표시와 매뉴얼은 보이지 않아요. 손짓을 확인하거나 다시 요청할 수 있어요.';
        configureRole();
        return;
      }
      if (msg.type === 'state') renderState(msg);
      if (msg.type === 'bomb-description' && role === 'mute') { $('message').textContent += ($('message').textContent ? '\n' : '') + msg.text; $('message').classList.remove('empty'); }
      if (msg.type === 'manual-result' && role === 'mute') { $('message').textContent = msg.text; $('message').classList.remove('empty'); }
      if (msg.type === 'gesture' && role === 'blind') { $('deafHint').style.display = 'block'; $('deafHint').textContent = `받은 손짓: ${msg.icon}`; $('operatorNote').textContent = '손짓 약속에 맞는 번호의 버튼을 누르세요.'; }
      if (msg.type === 'gesture-feedback' && role === 'mute') { $('message').textContent = msg.text; $('message').classList.remove('empty'); }
    };
    ws.onclose = () => { connected = false; status('연결이 종료됐어요. 서버를 실행하고 http://localhost:3000 에서 참가해 주세요.'); };
    ws.onerror = () => status('게임 서버에 연결할 수 없어요. 서버를 실행한 뒤 http://localhost:3000 으로 접속해 주세요.');
  }
  function configureRole() {
    document.querySelector('.arena .controls').style.display = 'none';
    if (role === 'blind') {
      $('signalLight').hidden = true;
      $('question').style.display = $('subhint').style.display = 'none';
      $('deafHint').style.display = 'block'; $('deafHint').textContent = '매뉴얼 담당자의 손짓을 기다리세요.';
      document.querySelector('.msg-head').style.display = $('message').style.display = $('messageButtons').style.display = 'none';
      $('choices').style.display = 'flex';
      $('choices').innerHTML = [1, 2, 3].map(number => '<button class="choice" data-index="' + (number - 1) + '" aria-label="' + number + '번 버튼">' + number + '번</button>').join('');
      $('operatorNote').textContent = '매뉴얼은 보이지 않아요. 손짓 약속: 주먹=1번 · 검지=2번 · V자=3번.';
      const bindChoices = () => $('choices').querySelectorAll('[data-index]').forEach(b => b.onclick = e => { e.stopPropagation(); send('answer', { choice: Number(b.dataset.index) }); });
      bindChoices();
      const observer = new MutationObserver(bindChoices); observer.observe($('choices'), { childList: true });
    } else if (role === 'mute') {
      $('question').style.display = 'block'; $('question').textContent = '폭탄 관찰 담당의 설명을 듣고 맞는 매뉴얼을 찾으세요.'; $('subhint').style.display = $('deafHint').style.display = 'none';
      $('choices').replaceChildren(); $('choices').style.display = 'grid'; $('messageButtons').style.display = 'grid';
      $('messageButtons').innerHTML = '';
      $('operatorNote').textContent = '정답 매뉴얼을 고르고 손짓을 보내세요. 해제 담당이 다시 요청하면 신호를 다시 보낼 수 있어요.';
    } else {
      $('choices').style.display = 'none'; $('question').style.display = 'none';
      $('subhint').style.display = $('deafHint').style.display = 'block';
      document.querySelector('.msg-head').style.display = $('message').style.display = $('messageButtons').style.display = 'none';
      $('observerActions').hidden = false;
      $('subhint').textContent = '폭탄 모습을 살펴보고 특징을 하나씩 말 없는 매뉴얼 담당에게 전달하세요.';
      $('deafHint').textContent = '관찰한 폭탄 신호를 불러오는 중…';
      $('operatorNote').textContent = '색, 기호, 점멸 방식을 각각 전달하면 매뉴얼 담당이 맞는 설명서를 찾을 수 있어요.';
      $('observerActions').innerHTML = '<label for="descriptionField">설명할 특징</label><select id="descriptionField"><option value="color">색</option><option value="symbol">기호</option><option value="pattern">점멸 방식</option></select><textarea id="descriptionText" maxlength="120" placeholder="폭탄 모습을 직접 설명해 주세요."></textarea><button class="primary" id="sendDescription" type="button" disabled>설명 보내기</button><small id="descriptionStatus">폭탄이 보이면 특징을 골라 설명을 적으세요.</small>';
      $('sendDescription').onclick = () => {
        const field = $('descriptionField').value, text = $('descriptionText').value.trim();
        if (!text || !activeState?.signal || (activeState.cluesSent || []).includes(field)) return;
        send('describe', { field, text });
        $('descriptionText').value = '';
        $('sendDescription').disabled = true;
        $('descriptionStatus').textContent = '설명을 보내는 중…';
      };
      $('descriptionField').onchange = () => updateDescriptionForm(activeState);
      $('descriptionText').oninput = () => updateDescriptionForm(activeState);
    }
  }
  function updateDescriptionForm(s) {
    if (!s?.signal) return;
    for (const option of $('descriptionField').options) option.disabled = (s.cluesSent || []).includes(option.value);
    if ($('descriptionField').selectedOptions[0]?.disabled) {
      const available = [...$('descriptionField').options].find(option => !option.disabled);
      if (available) $('descriptionField').value = available.value;
    }
    const field = $('descriptionField').value;
    const sent = (s.cluesSent || []).includes(field);
    const labels = { color: '색은 ' + s.signal.color, symbol: '기호는 ' + s.signal.symbol, pattern: '점멸 방식은 ' + s.signal.pattern };
    $('descriptionText').placeholder = '예: 표시등 ' + labels[field] + '인 것 같아요.';
    $('sendDescription').disabled = sent || !$('descriptionText').value.trim();
    $('descriptionStatus').textContent = (s.cluesSent || []).length === 3
      ? '세 가지 설명을 모두 보냈어요. 매뉴얼 담당이 확인하고 있어요.'
      : sent ? '이 특징은 이미 전달했어요. 다른 특징을 선택하세요.' : '직접 설명을 적고 보내기를 누르세요.';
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
      $('clearOverlay').hidden = true;
      $('failOverlay').hidden = true;
      if (renderedRunId !== s.runId) { renderedRunId = s.runId; renderedRound = -1; }
      if (renderedRound !== s.round) {
        renderedRound = s.round;
        $('round').textContent = 'LV ' + String(s.level).padStart(2, '0') + ' · MODULE 0' + (s.round + 1) + ' / 03';
        $('message').textContent = role === 'mute' ? '' : role === 'deaf' ? '폭탄 특징을 전달하세요.' : '매뉴얼 담당자의 손짓을 기다리세요.';
        $('message').classList.add('empty');
        $('deafHint').textContent = role === 'blind' ? '매뉴얼 담당자의 손짓을 기다리세요.' : '';
        if (role === 'blind' && lastStatus !== 'playing' && 'speechSynthesis' in window) {
          const u = new SpeechSynthesisUtterance('작전 시작. 매뉴얼 담당자의 손짓을 기다리세요.'); u.lang = 'ko-KR'; speechSynthesis.speak(u);
        }
      }
      if (role === 'mute') {
        $('question').style.display = 'block';
        $('question').textContent = s.cluesReady ? '세 가지 폭탄 설명을 확인하고 정확한 매뉴얼을 선택하세요.' : '폭탄 관찰 담당의 특징 설명을 기다리세요.';
        $('choices').innerHTML = (s.manuals || []).map(manual => '<button class="choice manual-choice" data-manual="' + manual.id + '"' + (!s.cluesReady || s.manualSelected ? ' disabled' : '') + '>' + manual.text + '</button>').join('');
        $('choices').querySelectorAll('[data-manual]').forEach(button => button.onclick = () => send('select-manual', { index: Number(button.dataset.manual) }));
        if (s.manualSelected) {
          $('messageButtons').innerHTML = [
            ['✊', '주먹'], ['☝️', '검지'], ['✌️', 'V자']
          ].map((item, index) => '<button class="msg-btn" data-gesture="' + index + '"' + (s.gestureSent ? ' disabled' : '') + '>' + item[0] + ' ' + item[1] + '</button>').join('');
          $('messageButtons').querySelectorAll('[data-gesture]').forEach(button => button.onclick = () => send('gesture', { choice: Number(button.dataset.gesture) }));
        } else $('messageButtons').innerHTML = '';
        $('operatorNote').textContent = s.gestureSent ? '손짓을 보냈어요. 확인 또는 다시 요청 신호를 기다리세요.' : s.manualSelected ? '매뉴얼의 번호에 맞는 손짓을 선택해 보내세요.' : '설명과 맞는 매뉴얼을 골라야 다음 단계로 갈 수 있어요.';
      }
      if (role === 'deaf') {
        const signal = s.signal;
        $('deafHint').textContent = signal ? '폭탄 모습 › 색 ' + signal.color + ' · 기호 ' + signal.symbol + ' · 점멸 ' + signal.pattern : '폭탄 신호를 불러오는 중…';
        updateDescriptionForm(s);
        $('operatorNote').textContent = '폭탄 모습을 직접 적어 말 없는 매뉴얼 담당에게 설명하세요.';
      }
      if (role === 'blind') {
        const signal = s.signal;
        $('bombDisplay').hidden = false;
        $('signalSymbol').textContent = ({ 별: '★', 원: '●', 삼각형: '▲' })[signal?.symbol] || '◇';
        $('signalPattern').textContent = ({ 고정: '━━━━', '느리게 점멸': '●  ●', '빠르게 점멸': '●●●' })[signal?.pattern] || '···';
        $('messageButtons').style.display = s.hasGesture ? 'grid' : 'none';
        $('messageButtons').innerHTML = s.hasGesture
          ? '<button class="msg-btn" data-feedback="understood">확인했어요</button><button class="msg-btn" data-feedback="repeat">다시 손짓해 주세요</button>'
          : '';
        $('messageButtons').querySelectorAll('[data-feedback]').forEach(button => button.onclick = () => send('gesture-feedback', { feedback: button.dataset.feedback }));
        if (!s.hasGesture) {
          $('deafHint').textContent = '매뉴얼 담당자의 손짓을 기다리세요.';
          $('operatorNote').textContent = '손짓을 받으면 번호 버튼을 누르거나, 다시 손짓을 요청할 수 있어요.';
        } else {
          $('operatorNote').textContent = '손짓 약속: 주먹=1번 · 검지=2번 · V자=3번. 이해했으면 확인, 헷갈리면 다시 요청을 누르세요.';
        }
      }
    }
    if (s.status === 'won' || s.status === 'failed') {
      $('overlay').style.display = 'none'; $('question').style.display = 'block';
      $('question').innerHTML = s.status === 'won' ? '<em>LEVEL CLEAR!</em> 폭탄을 해제했어요.' : '<em>작전 실패</em> 팀원과 다시 도전해 보세요.';
      $('deafHint').style.display = role === 'deaf' ? 'block' : 'none';
      $('message').textContent = s.status === 'won' ? 'MISSION COMPLETE · 함께 해냈어요!' : 'MISSION FAILED · 방장이 다시 시작할 수 있어요.';
      $('onlineStart').textContent = '방장이 새 게임을 시작할 수 있어요';
      if (s.status === 'won') {
        $('failOverlay').hidden = true;
        if (lastStatus !== 'won') showClear(s);
      } else {
        $('clearOverlay').hidden = true;
        $('failOverlay').hidden = false;
        $('failedLevel').textContent = 'LEVEL ' + String(s.level).padStart(2, '0');
        $('failureStrikes').textContent = s.strikes + ' / 3';
        $('failureTime').textContent = '남은 시간 ' + formatTime(s.timeLeft);
        $('failureReason').textContent = s.timeLeft <= 0 ? '제한 시간이 끝났어요.' : s.strikes >= 3 ? '실수가 세 번 누적됐어요.' : '팀원과 다시 도전해 보세요.';
        const canRestart = s.isHost && s.players.length === 3;
        $('restartLevelBtn').disabled = !canRestart;
        $('restartLevelBtn').textContent = canRestart ? '같은 레벨 다시 시작' : s.isHost ? '세 명이 모이면 다시 시작할 수 있어요' : '방장이 다시 시작할 수 있어요';
        $('restartInfo').textContent = '다시 시작하면 같은 레벨의 새로운 폭탄 패턴이 나옵니다.';
      }
    }
    if (s.status === 'paused') { $('overlay').style.display = 'grid'; status('플레이어 연결이 끊겨 작전을 멈췄어요. 다시 참가하면 이어갈 수 있어요.'); }
    if (s.status === 'waiting') { $('overlay').style.display = 'grid'; status('내 역할: ' + roleNames[role] + ' · 방 코드 ' + s.code + ' · ' + count + '/3명'); }
    lastStatus = s.status;
  }  $('createRoom').onclick = () => connect('create');
  $('refreshLeaderboard').onclick = loadLeaderboard;
  $('joinRoom').onclick = () => connect('join');
  $('onlineStart').onclick = () => send('start');
  $('nextLevelBtn').onclick = () => send('next-level');
  $('restartLevelBtn').onclick = () => send('start');
  $('readyBtn').onclick = () => { document.querySelector('.modal p').textContent = '폭탄 관찰 담당이 세 가지 특징을 전달합니다. 말 없는 매뉴얼 담당은 맞는 설명서를 찾고 손짓으로 알립니다. 색약 해제 담당은 확인하거나 다시 손짓을 요청한 뒤 번호 버튼을 누를 수 있어요.'; status('세 명 모두 다른 컴퓨터에서 같은 방 코드로 접속하면 됩니다.'); };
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
