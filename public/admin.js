(function () {
  'use strict';

  const {
    escapeHtml,
    formatClock,
    formatShortTime,
    formatRemaining,
    normalizeAnswer,
    apiRequest,
    subscribeLive,
    QRGen
  } = window.QuizShared;

  const SESSION_PIN_KEY = 'community_hub_admin_pin_v1';

  const el = {
    ttlSummary: document.getElementById('ttlSummary'),
    liveBadge: document.getElementById('liveBadge'),
    liveText: document.getElementById('liveText'),
    authView: document.getElementById('authView'),
    authForm: document.getElementById('authForm'),
    pinInput: document.getElementById('pinInput'),
    authBtn: document.getElementById('authBtn'),
    authError: document.getElementById('authError'),
    dashboardView: document.getElementById('dashboardView'),
    tabBtns: document.querySelectorAll('.tab-btn'),
    tabPanels: document.querySelectorAll('.tab-panel'),
    // Grade tab
    prevQBtn: document.getElementById('prevQBtn'),
    adminQNum: document.getElementById('adminQNum'),
    nextQViewBtn: document.getElementById('nextQViewBtn'),
    toggleLockBtn: document.getElementById('toggleLockBtn'),
    newNextQBtn: document.getElementById('newNextQBtn'),
    qLabelInput: document.getElementById('qLabelInput'),
    qKeyInput: document.getElementById('qKeyInput'),
    qPointsSelect: document.getElementById('qPointsSelect'),
    saveMetaBtn: document.getElementById('saveMetaBtn'),
    filterPills: document.getElementById('filterPills'),
    groupToggleBtn: document.getElementById('groupToggleBtn'),
    groupToggleState: document.getElementById('groupToggleState'),
    answerFeed: document.getElementById('answerFeed'),
    // Scoreboard tab
    activeTablesCount: document.getElementById('activeTablesCount'),
    scoreTableBody: document.getElementById('scoreTableBody'),
    // Audit tab
    auditTableFilter: document.getElementById('auditTableFilter'),
    auditQuestionFilter: document.getElementById('auditQuestionFilter'),
    auditSearchInput: document.getElementById('auditSearchInput'),
    auditFeed: document.getElementById('auditFeed'),
    // QR & Session tab
    baseUrlInput: document.getElementById('baseUrlInput'),
    generalQrBox: document.getElementById('generalQrBox'),
    retentionStatusBox: document.getElementById('retentionStatusBox'),
    retentionButtons: document.getElementById('retentionButtons'),
    resetSessionBtn: document.getElementById('resetSessionBtn'),
    togglePrintSheetBtn: document.getElementById('togglePrintSheetBtn'),
    printQrBtn: document.getElementById('printQrBtn'),
    printQrGrid: document.getElementById('printQrGrid'),
    toast: document.getElementById('toast')
  };

  let adminPin = sessionStorage.getItem(SESSION_PIN_KEY) || '';
  let state = null;
  let activeTab = 'grade';
  let activeFilter = 'all'; // all | pending | correct | wrong | missing
  let groupIdentical = false;
  let showPrintSheet = false;
  let lastMetaQuestion = null;
  let toastTimer = null;

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2500);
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

  function defaultBaseUrl() {
    if (window.location.protocol === 'file:') {
      return 'https://quiz.communityhub.ist/';
    }
    return `${window.location.origin}/`;
  }

  function normalizedBaseUrl() {
    let val = (el.baseUrlInput.value || defaultBaseUrl()).trim();
    if (!val) val = defaultBaseUrl();
    if (!/^https?:\/\//i.test(val)) val = `https://${val}`;
    return val.replace(/\/+$/, '');
  }

  async function fetchAdminState() {
    if (!adminPin) return;
    try {
      const next = await apiRequest('GET', '/api/admin/state', undefined, adminPin);
      state = next;
      showDashboard();
      render();
    } catch (err) {
      if (err.status === 401) {
        adminPin = '';
        sessionStorage.removeItem(SESSION_PIN_KEY);
        showAuth();
      }
    }
  }

  function showAuth() {
    el.authView.classList.remove('hidden');
    el.dashboardView.classList.add('hidden');
  }

  function showDashboard() {
    el.authView.classList.add('hidden');
    el.dashboardView.classList.remove('hidden');
  }

  function updateTtlDisplays() {
    if (!state) return;
    const rem = formatRemaining(state.expiresAt, Date.now());
    const expClock = formatShortTime(state.expiresAt);
    el.ttlSummary.textContent = `Saklama: ${state.retentionHours} sa · Silinme ${expClock} (${rem})`;
    el.retentionStatusBox.innerHTML = `<span>Oturum: <strong>${escapeHtml(state.sessionId)}</strong> · Otomatik silinme: <strong>${expClock}</strong> (Kalan: ${rem})</span>`;
  }

  function renderGradeTab() {
    const qNum = state.currentQuestion;
    const qMeta = state.questions[String(qNum)] || { number: qNum, label: '', answerKey: '', points: 1 };
    const tableCount = state.tableCount || 30;

    el.adminQNum.textContent = `Soru ${qNum}`;
    el.prevQBtn.disabled = qNum <= 1;

    if (state.questionOpen) {
      el.toggleLockBtn.className = 'btn btn-danger btn-sm';
      el.toggleLockBtn.textContent = '🔒 Cevapları Kilitle';
    } else {
      el.toggleLockBtn.className = 'btn btn-success btn-sm';
      el.toggleLockBtn.textContent = '🔓 Cevapları Aç';
    }

    // Populate metadata inputs when switching question
    if (lastMetaQuestion !== qNum) {
      lastMetaQuestion = qNum;
      el.qLabelInput.value = qMeta.label || '';
      el.qKeyInput.value = qMeta.answerKey || '';
      el.qPointsSelect.value = String(qMeta.points || 1);
    }

    // Gather answers for current question
    const currentAnswers = [];
    const answeredTableSet = new Set();
    for (const ans of Object.values(state.answers || {})) {
      if (ans.questionNumber === qNum) {
        currentAnswers.push(ans);
        answeredTableSet.add(ans.tableNumber);
      }
    }
    currentAnswers.sort((a, b) => a.tableNumber - b.tableNumber);

    const counts = {
      all: currentAnswers.length,
      pending: currentAnswers.filter((a) => a.status === 'pending').length,
      correct: currentAnswers.filter((a) => a.status === 'correct').length,
      wrong: currentAnswers.filter((a) => a.status === 'wrong').length,
      missing: tableCount - answeredTableSet.size
    };

    const filters = [
      { id: 'all', label: `Cevaplayan (${counts.all}/${tableCount})` },
      { id: 'pending', label: `Bekleyen (${counts.pending})` },
      { id: 'correct', label: `Doğru (${counts.correct})` },
      { id: 'wrong', label: `Yanlış (${counts.wrong})` },
      { id: 'missing', label: `Cevapsız (${counts.missing})` }
    ];

    el.filterPills.innerHTML = filters.map((f) =>
      `<button type="button" class="filter-pill ${activeFilter === f.id ? 'active' : ''}" data-filter="${f.id}">${f.label}</button>`
    ).join('');

    el.groupToggleBtn.classList.toggle('active', groupIdentical);
    el.groupToggleState.textContent = groupIdentical ? 'Açık' : 'Kapalı';

    // Missing tables view
    if (activeFilter === 'missing') {
      const missingHtml = [];
      for (let i = 1; i <= tableCount; i++) {
        if (answeredTableSet.has(i)) continue;
        const t = state.tables[String(i)];
        missingHtml.push(`<div class="answer-card unanswered">
          <div class="answer-main">
            <div class="answer-header">
              <span class="masa-chip">MASA ${i}</span>
              <strong>${t ? escapeHtml(t.teamName) : 'Henüz katılmadı'}</strong>
            </div>
            <div class="answer-sub">Soru ${qNum} için henüz cevap göndermedi.</div>
          </div>
        </div>`);
      }
      el.answerFeed.innerHTML = missingHtml.length
        ? missingHtml.join('')
        : `<div class="card" style="text-align:center; color:var(--green);">Tüm masalar Soru ${qNum} için cevap gönderdi!</div>`;
      return;
    }

    const filtered = currentAnswers.filter((a) => {
      if (activeFilter === 'all') return true;
      return a.status === activeFilter;
    });

    if (filtered.length === 0) {
      el.answerFeed.innerHTML = `<div class="card" style="text-align:center; color:var(--text-muted); padding:28px 16px;">
        ${currentAnswers.length === 0
          ? `Soru ${qNum} için masalardan cevap bekleniyor...`
          : 'Bu filtrede gösterilecek cevap yok.'}
      </div>`;
      return;
    }

    const keyNorm = qMeta.answerKey ? normalizeAnswer(qMeta.answerKey) : '';

    // Grouped Fast-Check Mode
    if (groupIdentical) {
      const groups = new Map();
      for (const ans of filtered) {
        const norm = normalizeAnswer(ans.text) || ans.text;
        if (!groups.has(norm)) {
          groups.set(norm, { norm, display: ans.text, items: [] });
        }
        groups.get(norm).items.push(ans);
      }

      const sortedGroups = Array.from(groups.values()).sort((a, b) => b.items.length - a.items.length);
      el.answerFeed.innerHTML = sortedGroups.map((g) => {
        const ids = g.items.map((x) => x.id);
        const allCorrect = g.items.every((x) => x.status === 'correct');
        const allWrong = g.items.every((x) => x.status === 'wrong');
        const matchesKey = keyNorm && g.norm === keyNorm;
        const cardStatus = allCorrect ? 'status-correct' : allWrong ? 'status-wrong' : '';
        const tableTags = g.items.map((x) => `M${x.tableNumber}`).join(', ');
        return `<div class="answer-card ${cardStatus}">
          <div class="answer-main">
            <div class="answer-header">
              <span class="pill pill-accent">${g.items.length} Masa Aynı Cevap</span>
              ${matchesKey ? '<span class="pill pill-open">★ Cevap Anahtarıyla Eşleşiyor</span>' : ''}
            </div>
            <div class="answer-text">${escapeHtml(g.display)}</div>
            <div class="answer-sub">Masalar: ${escapeHtml(tableTags)}</div>
          </div>
          <div class="grade-actions">
            <button type="button" class="btn btn-success grade-btn ${allCorrect ? 'active' : ''}" data-grade-ids="${escapeHtml(ids.join(','))}" data-grade-status="${allCorrect ? 'pending' : 'correct'}">
              ✓ Doğru (${g.items.length})
            </button>
            <button type="button" class="btn btn-danger grade-btn ${allWrong ? 'active' : ''}" data-grade-ids="${escapeHtml(ids.join(','))}" data-grade-status="${allWrong ? 'pending' : 'wrong'}">
              ✕ Yanlış
            </button>
          </div>
        </div>`;
      }).join('');
      return;
    }

    // Standard per-table view
    el.answerFeed.innerHTML = filtered.map((ans) => {
      const matchesKey = keyNorm && normalizeAnswer(ans.text) === keyNorm;
      const isCorrect = ans.status === 'correct';
      const isWrong = ans.status === 'wrong';
      const cardStatus = isCorrect ? 'status-correct' : isWrong ? 'status-wrong' : '';
      const revNote = ans.revisions && ans.revisions.length > 1
        ? ` · ${ans.revisions.length} düzenleme`
        : '';

      return `<div class="answer-card ${cardStatus}">
        <div class="answer-main">
          <div class="answer-header">
            <span class="masa-chip">MASA ${ans.tableNumber}</span>
            <strong>${escapeHtml(ans.teamName)}</strong>
            <span style="font-size:12px; color:var(--text-soft);">${formatClock(ans.updatedAt)}${revNote}</span>
            ${matchesKey ? '<span class="pill pill-open">★ Eşleşiyor</span>' : ''}
          </div>
          <div class="answer-text">${escapeHtml(ans.text)}</div>
        </div>
        <div class="grade-actions">
          <button type="button" class="btn btn-success grade-btn ${isCorrect ? 'active' : ''}" data-grade-ids="${escapeHtml(ans.id)}" data-grade-status="${isCorrect ? 'pending' : 'correct'}">
            ✓ Doğru
          </button>
          <button type="button" class="btn btn-danger grade-btn ${isWrong ? 'active' : ''}" data-grade-ids="${escapeHtml(ans.id)}" data-grade-status="${isWrong ? 'pending' : 'wrong'}">
            ✕ Yanlış
          </button>
        </div>
      </div>`;
    }).join('');
  }

  function renderScoreboardTab() {
    const tableCount = state.tableCount || 30;
    const rows = [];
    let activeCount = 0;

    for (let i = 1; i <= tableCount; i++) {
      const t = state.tables[String(i)];
      const tableAnswers = Object.values(state.answers || {}).filter((a) => a.tableNumber === i);
      if (t || tableAnswers.length > 0) activeCount++;
      const correctCount = tableAnswers.filter((a) => a.status === 'correct').length;
      const totalPoints = tableAnswers.reduce((s, a) => s + (a.status === 'correct' ? Number(a.points || 0) : 0), 0);
      rows.push({
        tableNumber: i,
        teamName: t ? t.teamName : '—',
        joined: Boolean(t || tableAnswers.length > 0),
        correctCount,
        answeredCount: tableAnswers.length,
        totalPoints
      });
    }

    rows.sort((a, b) => {
      if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
      if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
      if (a.joined !== b.joined) return a.joined ? -1 : 1;
      return a.tableNumber - b.tableNumber;
    });

    el.activeTablesCount.textContent = `${activeCount} / ${tableCount} Masa Aktif`;

    el.scoreTableBody.innerHTML = rows.map((r, idx) => {
      const rank = idx + 1;
      const rankCls = rank <= 3 && r.totalPoints > 0 ? `rank-badge rank-${rank}` : 'rank-badge';
      return `<tr style="${r.joined ? '' : 'opacity:0.45;'}">
        <td><span class="${rankCls}">${rank}</span></td>
        <td><strong>Masa ${r.tableNumber}</strong></td>
        <td>${escapeHtml(r.teamName)}</td>
        <td>${r.correctCount}</td>
        <td>${r.answeredCount}</td>
        <td><strong style="color:var(--accent); font-size:16px;">${r.totalPoints}</strong></td>
      </tr>`;
    }).join('');
  }

  function renderAuditTab() {
    const tableCount = state.tableCount || 30;
    const prevTableVal = el.auditTableFilter.value || 'all';
    const prevQVal = el.auditQuestionFilter.value || 'all';

    // Populate table select
    let tableOpts = '<option value="all">Tüm Masalar</option>';
    for (let i = 1; i <= tableCount; i++) {
      const t = state.tables[String(i)];
      tableOpts += `<option value="${i}">Masa ${i}${t ? ` — ${escapeHtml(t.teamName)}` : ''}</option>`;
    }
    el.auditTableFilter.innerHTML = tableOpts;
    el.auditTableFilter.value = prevTableVal;

    // Populate question select
    const qNums = Object.keys(state.questions || {}).map(Number).sort((a, b) => b - a);
    let qOpts = '<option value="all">Tüm Sorular</option>';
    for (const qn of qNums) {
      qOpts += `<option value="${qn}">Soru ${qn}</option>`;
    }
    el.auditQuestionFilter.innerHTML = qOpts;
    el.auditQuestionFilter.value = prevQVal;

    const selectedT = el.auditTableFilter.value;
    const selectedQ = el.auditQuestionFilter.value;
    const query = (el.auditSearchInput.value || '').trim().toLocaleLowerCase('tr-TR');

    const allAnswers = Object.values(state.answers || {})
      .filter((a) => {
        if (selectedT !== 'all' && String(a.tableNumber) !== selectedT) return false;
        if (selectedQ !== 'all' && String(a.questionNumber) !== selectedQ) return false;
        if (query) {
          const hay = `${a.text} ${a.teamName} masa ${a.tableNumber}`.toLocaleLowerCase('tr-TR');
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);

    if (allAnswers.length === 0) {
      el.auditFeed.innerHTML = `<div style="text-align:center; padding:24px; color:var(--text-muted);">Kayıtlı cevap bulunamadı.</div>`;
      return;
    }

    el.auditFeed.innerHTML = allAnswers.map((ans) => {
      const isCorrect = ans.status === 'correct';
      const isWrong = ans.status === 'wrong';
      const cardStatus = isCorrect ? 'status-correct' : isWrong ? 'status-wrong' : '';
      const qMeta = state.questions[String(ans.questionNumber)];
      const keyBadge = qMeta && qMeta.answerKey
        ? `<span class="pill pill-neutral">Anahtar: ${escapeHtml(qMeta.answerKey)}</span>`
        : '';

      let revHtml = '';
      if (ans.revisions && ans.revisions.length > 1) {
        const items = ans.revisions
          .map((r, i) => `<div>${i + 1}. [${formatClock(r.at)}] "${escapeHtml(r.text)}"</div>`)
          .join('');
        revHtml = `<div class="revision-list"><strong>Düzenleme geçmişi (${ans.revisions.length}):</strong>${items}</div>`;
      }

      return `<div class="answer-card ${cardStatus}">
        <div class="answer-main">
          <div class="answer-header">
            <span class="pill pill-accent">Soru ${ans.questionNumber}</span>
            <span class="masa-chip">MASA ${ans.tableNumber}</span>
            <strong>${escapeHtml(ans.teamName)}</strong>
            ${keyBadge}
          </div>
          <div class="answer-text">${escapeHtml(ans.text)}</div>
          <div class="answer-sub">
            İlk gönderim: ${formatClock(ans.submittedAt)} · Son kayıt: ${formatClock(ans.updatedAt)}
            ${ans.gradedAt ? ` · Kontrol: ${formatClock(ans.gradedAt)}` : ''}
          </div>
          ${revHtml}
        </div>
        <div class="grade-actions">
          <button type="button" class="btn btn-success grade-btn ${isCorrect ? 'active' : ''}" data-grade-ids="${escapeHtml(ans.id)}" data-grade-status="${isCorrect ? 'pending' : 'correct'}">
            ✓ Doğru
          </button>
          <button type="button" class="btn btn-danger grade-btn ${isWrong ? 'active' : ''}" data-grade-ids="${escapeHtml(ans.id)}" data-grade-status="${isWrong ? 'pending' : 'wrong'}">
            ✕ Yanlış
          </button>
        </div>
      </div>`;
    }).join('');
  }

  function renderQrTab() {
    if (!el.baseUrlInput.value) {
      el.baseUrlInput.value = defaultBaseUrl();
    }
    const base = normalizedBaseUrl();
    const generalUrl = `${base}/`;
    el.generalQrBox.innerHTML = `
      ${QRGen.toSVG(generalUrl, 210)}
      <div style="font-weight:900; font-size:16px;">Community Hub · Quiz Night</div>
      <div class="qr-url">${escapeHtml(generalUrl)}</div>
    `;

    // Retention buttons
    const btns = el.retentionButtons.querySelectorAll('[data-hours]');
    btns.forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.hours) === Number(state.retentionHours));
    });

    el.togglePrintSheetBtn.textContent = showPrintSheet ? '30 Kartı Gizle' : '30 Kartı Göster';
    el.printQrGrid.classList.toggle('hidden', !showPrintSheet);

    if (showPrintSheet) {
      const count = state.tableCount || 30;
      let cards = '';
      for (let i = 1; i <= count; i++) {
        const url = `${base}/?masa=${i}`;
        cards += `<div class="print-qr-card">
          <div class="qr-venue">Community Hub · Quiz Night</div>
          <div class="qr-masa">MASA ${i}</div>
          ${QRGen.toSVG(url, 150)}
          <div class="qr-hint">Cevap göndermek için okutun</div>
        </div>`;
      }
      el.printQrGrid.innerHTML = cards;
    }
  }

  function render() {
    if (!state) return;
    updateTtlDisplays();
    if (activeTab === 'grade') renderGradeTab();
    else if (activeTab === 'scores') renderScoreboardTab();
    else if (activeTab === 'audit') renderAuditTab();
    else if (activeTab === 'qr') renderQrTab();
  }

  // Event Handlers
  el.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.authError.classList.add('hidden');
    const pin = el.pinInput.value.trim();
    el.authBtn.disabled = true;
    try {
      const res = await apiRequest('POST', '/api/admin/auth', { pin });
      adminPin = pin;
      sessionStorage.setItem(SESSION_PIN_KEY, pin);
      state = res.state;
      showDashboard();
      render();
      showToast('Moderatör paneline hoş geldiniz.');
    } catch (err) {
      el.authError.textContent = err.message;
      el.authError.classList.remove('hidden');
    } finally {
      el.authBtn.disabled = false;
    }
  });

  el.tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      el.tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
      el.tabPanels.forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${activeTab}`));
      render();
    });
  });

  el.prevQBtn.addEventListener('click', async () => {
    if (!state || state.currentQuestion <= 1) return;
    const res = await apiRequest('POST', '/api/admin/question', {
      action: 'goto',
      questionNumber: state.currentQuestion - 1
    }, adminPin);
    state = res.state;
    lastMetaQuestion = null;
    render();
  });

  el.nextQViewBtn.addEventListener('click', async () => {
    if (!state) return;
    const res = await apiRequest('POST', '/api/admin/question', {
      action: 'goto',
      questionNumber: state.currentQuestion + 1
    }, adminPin);
    state = res.state;
    lastMetaQuestion = null;
    render();
  });

  el.newNextQBtn.addEventListener('click', async () => {
    if (!state) return;
    const res = await apiRequest('POST', '/api/admin/question', {
      action: 'next',
      points: 1
    }, adminPin);
    state = res.state;
    lastMetaQuestion = null;
    activeFilter = 'all';
    render();
    showToast(`Soru ${state.currentQuestion} tüm masalara açıldı!`);
  });

  el.toggleLockBtn.addEventListener('click', async () => {
    if (!state) return;
    const nextOpen = !state.questionOpen;
    const res = await apiRequest('POST', '/api/admin/question', {
      action: 'toggleLock',
      open: nextOpen
    }, adminPin);
    state = res.state;
    render();
    showToast(nextOpen ? `Soru ${state.currentQuestion} tekrar açıldı.` : `Soru ${state.currentQuestion} kilitlendi 🔒`);
  });

  el.saveMetaBtn.addEventListener('click', async () => {
    if (!state) return;
    const res = await apiRequest('POST', '/api/admin/question', {
      action: 'updateMeta',
      questionNumber: state.currentQuestion,
      label: el.qLabelInput.value,
      answerKey: el.qKeyInput.value,
      points: Number(el.qPointsSelect.value) || 1
    }, adminPin);
    state = res.state;
    render();
    showToast('Soru bilgileri kaydedildi.');
  });

  el.filterPills.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    activeFilter = btn.dataset.filter;
    renderGradeTab();
  });

  el.groupToggleBtn.addEventListener('click', () => {
    groupIdentical = !groupIdentical;
    renderGradeTab();
  });

  // Delegated 1-tap grading for both Grade tab and Audit tab
  async function handleGradeClick(e) {
    const btn = e.target.closest('[data-grade-ids]');
    if (!btn) return;
    const ids = btn.dataset.gradeIds.split(',').filter(Boolean);
    const status = btn.dataset.gradeStatus;
    try {
      const res = await apiRequest('POST', '/api/admin/grade', { ids, status }, adminPin);
      state = res.state;
      render();
    } catch (err) {
      showToast(err.message);
    }
  }
  el.answerFeed.addEventListener('click', handleGradeClick);
  el.auditFeed.addEventListener('click', handleGradeClick);

  el.auditTableFilter.addEventListener('change', renderAuditTab);
  el.auditQuestionFilter.addEventListener('change', renderAuditTab);
  el.auditSearchInput.addEventListener('input', renderAuditTab);

  el.baseUrlInput.addEventListener('input', () => {
    if (activeTab === 'qr') renderQrTab();
  });

  el.retentionButtons.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-hours]');
    if (!btn) return;
    const hours = Number(btn.dataset.hours);
    const res = await apiRequest('POST', '/api/admin/session', {
      action: 'setRetention',
      retentionHours: hours
    }, adminPin);
    state = res.state;
    render();
    showToast(`Veri saklama süresi ${hours} saat olarak ayarlandı.`);
  });

  el.resetSessionBtn.addEventListener('click', async () => {
    const confirmed = window.confirm(
      'Mevcut tüm cevaplar ve masa kayıtları kalıcı olarak silinecek ve yeni Quiz Night başlatılacak. Emin misiniz?'
    );
    if (!confirmed) return;
    const res = await apiRequest('POST', '/api/admin/session', {
      action: 'reset',
      retentionHours: state.retentionHours
    }, adminPin);
    state = res.state;
    lastMetaQuestion = null;
    activeFilter = 'all';
    render();
    showToast('Yeni Quiz Night oturumu başlatıldı!');
  });

  el.togglePrintSheetBtn.addEventListener('click', () => {
    showPrintSheet = !showPrintSheet;
    renderQrTab();
  });

  el.printQrBtn.addEventListener('click', () => {
    showPrintSheet = true;
    renderQrTab();
    setTimeout(() => window.print(), 100);
  });

  // Boot
  subscribeLive(() => fetchAdminState(), setConnectionStatus);
  if (adminPin) {
    fetchAdminState();
  } else {
    showAuth();
  }
  setInterval(updateTtlDisplays, 30000);
})();
