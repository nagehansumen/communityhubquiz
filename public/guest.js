(function () {
  'use strict';

  const {
    escapeHtml,
    formatClock,
    formatRemaining,
    apiRequest,
    subscribeLive
  } = window.QuizShared;

  const LOCAL_PROFILE_KEY = 'community_hub_guest_profile_v1';

  const el = {
    liveBadge: document.getElementById('liveBadge'),
    liveText: document.getElementById('liveText'),
    setupView: document.getElementById('setupView'),
    playView: document.getElementById('playView'),
    qrPrefillNote: document.getElementById('qrPrefillNote'),
    qrPrefillText: document.getElementById('qrPrefillText'),
    maxTablesLabel: document.getElementById('maxTablesLabel'),
    tableGrid: document.getElementById('tableGrid'),
    joinForm: document.getElementById('joinForm'),
    teamNameInput: document.getElementById('teamNameInput'),
    joinBtn: document.getElementById('joinBtn'),
    setupError: document.getElementById('setupError'),
    activeMasaChip: document.getElementById('activeMasaChip'),
    activeTeamName: document.getElementById('activeTeamName'),
    changeTableBtn: document.getElementById('changeTableBtn'),
    questionNumDisplay: document.getElementById('questionNumDisplay'),
    questionPointsBadge: document.getElementById('questionPointsBadge'),
    questionStatusPill: document.getElementById('questionStatusPill'),
    questionLabelDisplay: document.getElementById('questionLabelDisplay'),
    answerForm: document.getElementById('answerForm'),
    answerInput: document.getElementById('answerInput'),
    submitAnswerBtn: document.getElementById('submitAnswerBtn'),
    answerFeedback: document.getElementById('answerFeedback'),
    myScorePill: document.getElementById('myScorePill'),
    myHistoryList: document.getElementById('myHistoryList'),
    retentionNote: document.getElementById('retentionNote'),
    toast: document.getElementById('toast')
  };

  let state = null;
  let profile = loadProfile();
  let selectedTable = profile.tableNumber || getTableFromQuery() || 0;
  let forceSetup = false;
  let lastRenderedQuestion = null;
  let toastTimer = null;

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
  }

  function getTableFromQuery() {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('masa') || params.get('table');
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 ? n : 0;
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(LOCAL_PROFILE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
    return { sessionId: null, tableNumber: 0, teamName: '' };
  }

  function saveProfile(p) {
    profile = p;
    try {
      localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(p));
    } catch {
      // ignore
    }
  }

  function setConnectionStatus(mode) {
    el.liveBadge.className = 'live-badge';
    if (mode === 'live') {
      el.liveBadge.classList.add('live');
      el.liveText.textContent = 'Canlı';
    } else if (mode === 'demo') {
      el.liveBadge.classList.add('demo');
      el.liveText.textContent = 'Yerel Demo';
    } else {
      el.liveText.textContent = 'Yenileniyor...';
    }
  }

  async function fetchState() {
    const queryTable = profile.tableNumber || selectedTable || 0;
    try {
      const next = await apiRequest('GET', `/api/state?table=${queryTable}`);

      // If a brand new quiz night session started, keep table # from QR/profile if valid,
      // but clear old team registration so the new night starts clean
      if (profile.sessionId && profile.sessionId !== next.sessionId) {
        const qrTable = getTableFromQuery();
        saveProfile({ sessionId: next.sessionId, tableNumber: 0, teamName: '' });
        selectedTable = qrTable || 0;
        lastRenderedQuestion = null;
        showToast('Yeni Quiz Night oturumu başladı.');
      }

      // Sync team name if a teammate updated it on the same table
      if (profile.tableNumber && next.tables && next.tables[String(profile.tableNumber)]) {
        const serverName = next.tables[String(profile.tableNumber)].teamName;
        if (serverName && serverName !== profile.teamName) {
          saveProfile({ ...profile, teamName: serverName });
        }
      }

      state = next;
      render();
    } catch (err) {
      console.error(err);
    }
  }

  function renderSetup() {
    el.setupView.classList.remove('hidden');
    el.playView.classList.add('hidden');

    const count = state.tableCount || 30;
    el.maxTablesLabel.textContent = String(count);

    const qrTable = getTableFromQuery();
    if (qrTable && qrTable <= count) {
      if (!selectedTable) selectedTable = qrTable;
      el.qrPrefillNote.classList.remove('hidden');
      el.qrPrefillText.textContent = `Masa ${qrTable} QR kodu algılandı. Takım adınızı yazıp katılabilirsiniz.`;
    } else {
      el.qrPrefillNote.classList.add('hidden');
    }

    const existingTeam = selectedTable && state.tables[String(selectedTable)]
      ? state.tables[String(selectedTable)].teamName
      : '';

    if (existingTeam && !el.teamNameInput.value.trim()) {
      el.teamNameInput.value = existingTeam;
    }

    let html = '';
    for (let i = 1; i <= count; i++) {
      const t = state.tables[String(i)];
      const isSelected = selectedTable === i;
      const cls = ['table-btn'];
      if (t) cls.push('occupied');
      if (isSelected) cls.push('selected');
      html += `<button type="button" class="${cls.join(' ')}" data-table="${i}">
        <span>${i}</span>
        <span class="t-sub">${t ? escapeHtml(t.teamName) : 'Boş'}</span>
      </button>`;
    }
    el.tableGrid.innerHTML = html;
  }

  function renderPlay() {
    el.setupView.classList.add('hidden');
    el.playView.classList.remove('hidden');

    const qNum = state.currentQuestion;
    const isOpen = state.questionOpen;
    const activeQ = state.activeQuestion || { number: qNum, label: '', points: 1 };
    const myCurrent = state.myAnswers ? state.myAnswers[String(qNum)] : null;

    el.activeMasaChip.textContent = `MASA ${profile.tableNumber}`;
    el.activeTeamName.textContent = profile.teamName || `Masa ${profile.tableNumber}`;

    el.questionNumDisplay.textContent = `Soru ${qNum}`;

    if (activeQ.points && activeQ.points > 1) {
      el.questionPointsBadge.textContent = `+${activeQ.points} Puan`;
      el.questionPointsBadge.classList.remove('hidden');
    } else {
      el.questionPointsBadge.classList.add('hidden');
    }

    if (activeQ.label) {
      el.questionLabelDisplay.textContent = activeQ.label;
      el.questionLabelDisplay.classList.remove('hidden');
    } else {
      el.questionLabelDisplay.classList.add('hidden');
    }

    if (isOpen) {
      el.questionStatusPill.className = 'pill pill-open';
      el.questionStatusPill.textContent = '● Cevaplar Açık';
      el.answerInput.disabled = false;
      el.submitAnswerBtn.disabled = false;
    } else {
      el.questionStatusPill.className = 'pill pill-locked';
      el.questionStatusPill.textContent = '🔒 Süre Doldu';
      el.answerInput.disabled = true;
      el.submitAnswerBtn.disabled = true;
    }

    // When moderator advances to a new question, reset input box cleanly
    if (lastRenderedQuestion !== qNum) {
      lastRenderedQuestion = qNum;
      el.answerInput.value = myCurrent ? myCurrent.text : '';
      if (!myCurrent && isOpen) {
        // Gentle scroll to top for new question on mobile
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }

    if (myCurrent) {
      el.submitAnswerBtn.textContent = isOpen ? 'Cevabı Güncelle' : 'Cevap Kilitlendi';
      el.answerFeedback.classList.remove('hidden');
      el.answerFeedback.className = 'status-banner ok';
      el.answerFeedback.innerHTML = `<span>✓ Kaydedildi: <strong>${escapeHtml(myCurrent.text)}</strong></span><span>${formatClock(myCurrent.updatedAt)}</span>`;
    } else {
      el.submitAnswerBtn.textContent = isOpen ? 'Cevabı Gönder' : 'Süre Doldu';
      if (!isOpen) {
        el.answerFeedback.classList.remove('hidden');
        el.answerFeedback.className = 'status-banner warn';
        el.answerFeedback.innerHTML = `<span>Bu soru için cevap süresi kapandı. Yeni soruyu bekleyin.</span>`;
      } else {
        el.answerFeedback.classList.add('hidden');
      }
    }

    // Render personal answer history
    const answersArr = Object.values(state.myAnswers || {}).sort((a, b) => b.questionNumber - a.questionNumber);
    const totalPoints = answersArr.reduce((sum, a) => sum + (a.status === 'correct' ? Number(a.points || 0) : 0), 0);
    el.myScorePill.textContent = `${totalPoints} Puan`;

    if (answersArr.length === 0) {
      el.myHistoryList.innerHTML = `<div style="font-size:13.5px; color:var(--text-soft);">Henüz cevap göndermediniz.</div>`;
    } else {
      el.myHistoryList.innerHTML = answersArr.map((a) => {
        let badge = `<span class="pill pill-neutral">Kontrol bekliyor</span>`;
        if (a.status === 'correct') badge = `<span class="pill pill-open">✓ Doğru (+${a.points})</span>`;
        else if (a.status === 'wrong') badge = `<span class="pill pill-locked">✕ Yanlış</span>`;
        return `<div class="history-item">
          <div style="min-width:0;">
            <div class="history-q">Soru ${a.questionNumber}</div>
            <div class="history-text">${escapeHtml(a.text)}</div>
            <div class="history-time">Gönderim: ${formatClock(a.updatedAt)}</div>
          </div>
          <div style="flex-shrink:0;">${badge}</div>
        </div>`;
      }).join('');
    }
  }

  function render() {
    if (!state) return;

    const rem = formatRemaining(state.expiresAt, state.serverNow);
    el.retentionNote.textContent = `Bu gecenin cevapları olası itirazlar için ${state.retentionHours} saat saklanır (kalan: ${rem}), ardından otomatik silinir.`;

    const isRegistered = !forceSetup && profile.tableNumber >= 1 && profile.tableNumber <= state.tableCount && profile.teamName;
    if (isRegistered) {
      renderPlay();
    } else {
      renderSetup();
    }
  }

  // Event Listeners
  el.tableGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-table]');
    if (!btn) return;
    selectedTable = Number(btn.dataset.table);
    el.setupError.classList.add('hidden');
    const existing = state && state.tables[String(selectedTable)];
    if (existing) {
      el.teamNameInput.value = existing.teamName;
    } else if (!profile.teamName) {
      el.teamNameInput.value = '';
    }
    renderSetup();
    el.teamNameInput.focus();
  });

  el.joinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.setupError.classList.add('hidden');
    const teamName = el.teamNameInput.value.trim();

    if (!selectedTable) {
      el.setupError.textContent = 'Lütfen önce masa numaranızı seçin.';
      el.setupError.classList.remove('hidden');
      return;
    }
    if (!teamName) {
      el.setupError.textContent = 'Lütfen bir takım adı yazın.';
      el.setupError.classList.remove('hidden');
      return;
    }

    el.joinBtn.disabled = true;
    try {
      const res = await apiRequest('POST', '/api/table/join', {
        tableNumber: selectedTable,
        teamName
      });
      saveProfile({
        sessionId: res.state.sessionId,
        tableNumber: selectedTable,
        teamName: res.table.teamName
      });
      forceSetup = false;
      lastRenderedQuestion = null;
      state = res.state;
      render();
      showToast(`Masa ${selectedTable} olarak katıldınız!`);
    } catch (err) {
      el.setupError.textContent = err.message;
      el.setupError.classList.remove('hidden');
    } finally {
      el.joinBtn.disabled = false;
    }
  });

  el.changeTableBtn.addEventListener('click', () => {
    forceSetup = true;
    selectedTable = profile.tableNumber;
    el.teamNameInput.value = profile.teamName || '';
    render();
  });

  el.answerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state || !state.questionOpen) return;

    const text = el.answerInput.value.trim();
    if (!text) {
      showToast('Lütfen cevabınızı yazın.');
      el.answerInput.focus();
      return;
    }

    el.submitAnswerBtn.disabled = true;
    try {
      const res = await apiRequest('POST', '/api/answer', {
        tableNumber: profile.tableNumber,
        teamName: profile.teamName,
        questionNumber: state.currentQuestion,
        text
      });
      state = res.state;
      render();
      showToast(`Soru ${state.currentQuestion} cevabı iletildi ✓`);
    } catch (err) {
      showToast(err.message);
      await fetchState();
    } finally {
      el.submitAnswerBtn.disabled = !(state && state.questionOpen);
    }
  });

  // Allow Ctrl/Cmd+Enter to submit quickly
  el.answerInput.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      el.answerForm.requestSubmit();
    }
  });

  // Boot
  subscribeLive(() => fetchState(), setConnectionStatus);
  fetchState();
  setInterval(() => {
    if (state) {
      const rem = formatRemaining(state.expiresAt, Date.now());
      el.retentionNote.textContent = `Bu gecenin cevapları olası itirazlar için ${state.retentionHours} saat saklanır (kalan: ${rem}), ardından otomatik silinir.`;
    }
  }, 30000);
})();
