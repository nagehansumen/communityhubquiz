(function (global) {
  'use strict';

  const STORAGE_KEY = 'community_hub_quiz_local_session_v1';
  const CHANNEL_NAME = 'community_hub_quiz_sync_v1';
  const DEMO_ADMIN_PIN = 'hub2026';

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatClock(ts) {
    if (!ts) return '--:--:--';
    const d = new Date(ts);
    return d.toLocaleTimeString('tr-TR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function formatShortTime(ts) {
    if (!ts) return '--:--';
    const d = new Date(ts);
    return d.toLocaleTimeString('tr-TR', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatRemaining(expiresAt, nowTs) {
    const diff = Math.max(0, expiresAt - (nowTs || Date.now()));
    const totalMins = Math.floor(diff / 60000);
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    if (hrs <= 0 && mins <= 0) return 'Süre doluyor';
    if (hrs === 0) return `${mins} dk`;
    return `${hrs} sa ${String(mins).padStart(2, '0')} dk`;
  }

  function normalizeAnswer(text) {
    return String(text || '')
      .toLocaleLowerCase('tr-TR')
      .replace(/[.,!?;:'"`’“”\-–—()\[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function clampInt(val, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  // =========================================================================
  // Standalone localStorage + BroadcastChannel Engine (when opened via file://)
  // =========================================================================
  const LocalEngine = (function () {
    let channel = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(CHANNEL_NAME);
      }
    } catch {
      channel = null;
    }

    function freshSession(retentionHours = 6, tableCount = 30) {
      const now = Date.now();
      const hrs = clampInt(retentionHours, 5, 8);
      const ymd = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
      const rand = Math.random().toString(16).slice(2, 8);
      return {
        sessionId: `ch-${ymd}-${rand}`,
        venueName: 'Community Hub',
        tableCount: clampInt(tableCount, 1, 100),
        createdAt: now,
        retentionHours: hrs,
        expiresAt: now + hrs * 3600 * 1000,
        version: 1,
        currentQuestion: 1,
        questionOpen: true,
        questions: {
          '1': { number: 1, label: '', answerKey: '', points: 1, openedAt: now, lockedAt: null }
        },
        tables: {},
        answers: {}
      };
    }

    function load() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.expiresAt > Date.now()) {
            return parsed;
          }
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // ignore
      }
      const s = freshSession();
      save(s, false);
      return s;
    }

    function save(s, broadcast = true) {
      s.version = (s.version || 0) + 1;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
      if (broadcast && channel) {
        channel.postMessage({ type: 'update', version: s.version });
      }
    }

    function ensureQuestion(s, num) {
      const k = String(num);
      if (!s.questions[k]) {
        s.questions[k] = { number: num, label: '', answerKey: '', points: 1, openedAt: Date.now(), lockedAt: null };
      }
      return s.questions[k];
    }

    function buildGuestState(s, tableNum) {
      const activeQ = s.questions[String(s.currentQuestion)] || {
        number: s.currentQuestion,
        label: '',
        points: 1
      };
      const tables = {};
      for (const [k, t] of Object.entries(s.tables)) {
        tables[k] = { number: t.number, teamName: t.teamName };
      }
      const myAnswers = {};
      if (tableNum >= 1 && tableNum <= s.tableCount) {
        for (const ans of Object.values(s.answers)) {
          if (ans.tableNumber === tableNum) {
            myAnswers[String(ans.questionNumber)] = {
              questionNumber: ans.questionNumber,
              text: ans.text,
              submittedAt: ans.submittedAt,
              updatedAt: ans.updatedAt,
              status: ans.status,
              points: ans.points
            };
          }
        }
      }
      return {
        sessionId: s.sessionId,
        venueName: s.venueName,
        tableCount: s.tableCount,
        retentionHours: s.retentionHours,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        version: s.version,
        currentQuestion: s.currentQuestion,
        questionOpen: s.questionOpen,
        activeQuestion: {
          number: activeQ.number,
          label: activeQ.label || '',
          points: activeQ.points || 1
        },
        tables,
        myAnswers,
        serverNow: Date.now()
      };
    }

    function sanitize(val, maxLen) {
      return String(val || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
    }

    async function request(method, path, body, pin) {
      const s = load();

      if (method === 'GET' && path.startsWith('/api/state')) {
        const m = path.match(/table=(\d+)/);
        const t = m ? Number(m[1]) : 0;
        return buildGuestState(s, t);
      }

      if (method === 'POST' && path === '/api/table/join') {
        const tableNumber = Number(body.tableNumber);
        const teamName = sanitize(body.teamName, 48);
        if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > s.tableCount) {
          throw new Error(`Geçerli bir masa numarası seçin (1-${s.tableCount}).`);
        }
        if (!teamName) throw new Error('Lütfen bir takım adı yazın.');
        const key = String(tableNumber);
        s.tables[key] = {
          number: tableNumber,
          teamName,
          joinedAt: s.tables[key]?.joinedAt || Date.now(),
          updatedAt: Date.now()
        };
        save(s);
        return { ok: true, table: s.tables[key], state: buildGuestState(s, tableNumber) };
      }

      if (method === 'POST' && path === '/api/answer') {
        const tableNumber = Number(body.tableNumber);
        const questionNumber = Number(body.questionNumber || s.currentQuestion);
        const text = sanitize(body.text, 280);
        const providedTeam = sanitize(body.teamName, 48);
        if (!s.questionOpen) throw new Error('Bu soru için cevap süresi kapandı.');
        if (questionNumber !== s.currentQuestion) throw new Error(`Şu an aktif soru Soru ${s.currentQuestion}.`);
        if (!text) throw new Error('Lütfen cevabınızı yazın.');

        const tKey = String(tableNumber);
        if (!s.tables[tKey]) {
          s.tables[tKey] = {
            number: tableNumber,
            teamName: providedTeam || `Masa ${tableNumber}`,
            joinedAt: Date.now(),
            updatedAt: Date.now()
          };
        }
        const teamName = s.tables[tKey].teamName;
        const ansId = `${questionNumber}:${tableNumber}`;
        const now = Date.now();
        const prev = s.answers[ansId];
        if (prev) {
          const revs = Array.isArray(prev.revisions) ? prev.revisions.slice(-19) : [];
          if (prev.text !== text) revs.push({ text, at: now });
          const changed = prev.text !== text;
          s.answers[ansId] = {
            ...prev,
            teamName,
            text,
            updatedAt: now,
            revisions: revs,
            status: changed ? 'pending' : prev.status,
            points: changed ? 0 : prev.points,
            gradedAt: changed ? null : prev.gradedAt
          };
        } else {
          s.answers[ansId] = {
            id: ansId,
            questionNumber,
            tableNumber,
            teamName,
            text,
            submittedAt: now,
            updatedAt: now,
            revisions: [{ text, at: now }],
            status: 'pending',
            points: 0,
            gradedAt: null
          };
        }
        save(s);
        return { ok: true, answer: s.answers[ansId], state: buildGuestState(s, tableNumber) };
      }

      if (method === 'POST' && path === '/api/admin/auth') {
        if (String(body.pin || '').trim() !== DEMO_ADMIN_PIN) {
          throw new Error('Moderatör kodu hatalı (Yerel demo kodu: hub2026).');
        }
        return { ok: true, state: { ...s, serverNow: Date.now() } };
      }

      if (path.startsWith('/api/admin/')) {
        if (String(pin || '').trim() !== DEMO_ADMIN_PIN) {
          throw new Error('Yetkisiz erişim. Moderatör kodunu girin.');
        }
        if (method === 'GET' && path === '/api/admin/state') {
          return { ...s, serverNow: Date.now() };
        }
        if (method === 'POST' && path === '/api/admin/question') {
          if (body.action === 'next') {
            s.currentQuestion += 1;
            s.questionOpen = true;
            const q = ensureQuestion(s, s.currentQuestion);
            q.label = sanitize(body.label, 160);
            q.answerKey = sanitize(body.answerKey, 160);
            q.points = clampInt(body.points || 1, 1, 10);
            q.openedAt = Date.now();
            q.lockedAt = null;
          } else if (body.action === 'goto') {
            s.currentQuestion = clampInt(body.questionNumber || 1, 1, 200);
            ensureQuestion(s, s.currentQuestion);
            if (typeof body.open === 'boolean') s.questionOpen = body.open;
          } else if (body.action === 'toggleLock') {
            s.questionOpen = Boolean(body.open);
            const q = ensureQuestion(s, s.currentQuestion);
            q.lockedAt = s.questionOpen ? null : Date.now();
          } else if (body.action === 'updateMeta') {
            const target = clampInt(body.questionNumber || s.currentQuestion, 1, 200);
            const q = ensureQuestion(s, target);
            if (typeof body.label === 'string') q.label = sanitize(body.label, 160);
            if (typeof body.answerKey === 'string') q.answerKey = sanitize(body.answerKey, 160);
            if (body.points !== undefined) {
              q.points = clampInt(body.points, 1, 10);
              for (const ans of Object.values(s.answers)) {
                if (ans.questionNumber === target && ans.status === 'correct') ans.points = q.points;
              }
            }
          }
          save(s);
          return { ok: true, state: { ...s, serverNow: Date.now() } };
        }
        if (method === 'POST' && path === '/api/admin/grade') {
          const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [];
          const now = Date.now();
          let updated = 0;
          for (const id of ids) {
            const ans = s.answers[String(id)];
            if (!ans) continue;
            const q = ensureQuestion(s, ans.questionNumber);
            ans.status = body.status;
            ans.points = body.status === 'correct' ? (body.points !== undefined ? clampInt(body.points, 0, 20) : q.points || 1) : 0;
            ans.gradedAt = body.status === 'pending' ? null : now;
            updated++;
          }
          save(s);
          return { ok: true, updated, state: { ...s, serverNow: Date.now() } };
        }
        if (method === 'POST' && path === '/api/admin/session') {
          if (body.action === 'setRetention') {
            const hrs = clampInt(body.retentionHours, 5, 8);
            s.retentionHours = hrs;
            s.expiresAt = s.createdAt + hrs * 3600 * 1000;
            save(s);
          } else if (body.action === 'reset') {
            const fresh = freshSession(body.retentionHours || s.retentionHours, body.tableCount || s.tableCount);
            save(fresh);
            return { ok: true, state: { ...fresh, serverNow: Date.now() } };
          } else if (body.action === 'renameTable') {
            const tNum = Number(body.tableNumber);
            const tName = sanitize(body.teamName, 48) || `Masa ${tNum}`;
            s.tables[String(tNum)] = {
              number: tNum,
              teamName: tName,
              joinedAt: s.tables[String(tNum)]?.joinedAt || Date.now(),
              updatedAt: Date.now()
            };
            for (const ans of Object.values(s.answers)) {
              if (ans.tableNumber === tNum) ans.teamName = tName;
            }
            save(s);
          }
          return { ok: true, state: { ...s, serverNow: Date.now() } };
        }
      }
      throw new Error('Bilinmeyen istek.');
    }

    function subscribe(onUpdate) {
      const storageHandler = (e) => {
        if (e.key === STORAGE_KEY) onUpdate();
      };
      window.addEventListener('storage', storageHandler);
      if (channel) {
        channel.onmessage = () => onUpdate();
      }
      return () => {
        window.removeEventListener('storage', storageHandler);
        if (channel) channel.onmessage = null;
      };
    }

    return { request, subscribe };
  })();

  // =========================================================================
  // Unified QuizAPI Client (HTTP + SSE with file:// demo fallback)
  // =========================================================================
  const isLocalFile = window.location.protocol === 'file:';

  async function apiRequest(method, path, body, adminPin) {
    if (isLocalFile) {
      return LocalEngine.request(method, path, body, adminPin);
    }

    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (adminPin) headers['X-Admin-Pin'] = adminPin;

    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Sunucu hatası (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function subscribeLive(onUpdate, onStatusChange) {
    if (isLocalFile) {
      if (onStatusChange) onStatusChange('demo');
      return LocalEngine.subscribe(onUpdate);
    }

    let es = null;
    let pollTimer = null;
    let closed = false;

    function startPolling() {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        if (!closed) onUpdate();
      }, 4000);
    }

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function connect() {
      if (closed) return;
      try {
        es = new EventSource('/api/events');
        es.onopen = () => {
          stopPolling();
          if (onStatusChange) onStatusChange('live');
        };
        es.addEventListener('connected', () => {
          stopPolling();
          if (onStatusChange) onStatusChange('live');
        });
        es.addEventListener('update', () => {
          onUpdate();
        });
        es.onerror = () => {
          if (onStatusChange) onStatusChange('reconnecting');
          startPolling();
        };
      } catch {
        if (onStatusChange) onStatusChange('reconnecting');
        startPolling();
      }
    }

    connect();

    // Refresh immediately when phone screen wakes up or tab regains focus
    const onVis = () => {
      if (document.visibilityState === 'visible') onUpdate();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      closed = true;
      stopPolling();
      document.removeEventListener('visibilitychange', onVis);
      if (es) es.close();
    };
  }

  // =========================================================================
  // Self-Contained Pure-JS QR Code Generator (ISO/IEC 18004, Byte Mode, ECC-L)
  // Zero external dependencies - works offline on venue Wi-Fi!
  // Supports Versions 1 to 10 (up to 271 UTF-8 bytes)
  // =========================================================================
  const QRGen = (function () {
    // Version table for ECC Level L: [totalCodewords, ecPerBlock, numBlocks]
    const VERSION_L = [
      null,
      [26, 7, 1],    // V1:  21x21, 19 data bytes
      [44, 10, 1],   // V2:  25x25, 34 data bytes
      [70, 15, 1],   // V3:  29x29, 55 data bytes
      [100, 20, 1],  // V4:  33x33, 80 data bytes
      [134, 26, 1],  // V5:  37x37, 108 data bytes
      [172, 18, 2],  // V6:  41x41, 136 data bytes (2 blocks)
      [196, 20, 2],  // V7:  45x45, 156 data bytes
      [242, 24, 2],  // V8:  49x49, 194 data bytes
      [292, 30, 2],  // V9:  53x53, 232 data bytes
      [346, 18, 4]   // V10: 57x57, 274 data bytes (2x68 + 2x69)
    ];

    const ALIGN_POS = [
      null,
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50]
    ];

    // GF(256) with primitive polynomial 0x11d
    const EXP = new Uint8Array(512);
    const LOG = new Uint8Array(256);
    (function initGF() {
      let x = 1;
      for (let i = 0; i < 255; i++) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
      }
      for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    })();

    function gfMul(a, b) {
      if (a === 0 || b === 0) return 0;
      return EXP[LOG[a] + LOG[b]];
    }

    function rsGenerator(degree) {
      let poly = [1];
      for (let i = 0; i < degree; i++) {
        const next = new Array(poly.length + 1).fill(0);
        const factor = EXP[i];
        for (let j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], factor);
        }
        poly = next;
      }
      return poly;
    }

    function rsRemainder(data, ecCount) {
      const gen = rsGenerator(ecCount);
      const rem = new Uint8Array(ecCount);
      for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ rem[0];
        for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
        rem[ecCount - 1] = 0;
        if (factor !== 0) {
          for (let j = 0; j < ecCount; j++) {
            rem[j] ^= gfMul(gen[j + 1], factor);
          }
        }
      }
      return Array.from(rem);
    }

    function utf8Bytes(str) {
      if (typeof TextEncoder !== 'undefined') {
        return Array.from(new TextEncoder().encode(str));
      }
      const out = [];
      for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        if (c < 128) out.push(c);
        else if (c < 2048) out.push(192 | (c >> 6), 128 | (c & 63));
        else out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
      }
      return out;
    }

    function pickVersion(byteLen) {
      for (let v = 1; v < VERSION_L.length; v++) {
        const [totalCw, ecPerBlock, blocks] = VERSION_L[v];
        const dataCw = totalCw - ecPerBlock * blocks;
        const countBits = v <= 9 ? 8 : 16;
        const neededBits = 4 + countBits + byteLen * 8;
        if (neededBits <= dataCw * 8) return v;
      }
      throw new Error('QR içeriği çok uzun.');
    }

    function encodeData(bytes, version) {
      const [totalCw, ecPerBlock, numBlocks] = VERSION_L[version];
      const dataCw = totalCw - ecPerBlock * numBlocks;
      const bits = [];
      const pushBits = (val, len) => {
        for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
      };

      // Mode: Byte (0100)
      pushBits(0b0100, 4);
      // Character count indicator
      pushBits(bytes.length, version <= 9 ? 8 : 16);
      // Payload bytes
      for (const b of bytes) pushBits(b, 8);
      // Terminator (up to 4 zeros)
      const capBits = dataCw * 8;
      const term = Math.min(4, capBits - bits.length);
      for (let i = 0; i < term; i++) bits.push(0);
      // Byte boundary pad
      while (bits.length % 8 !== 0) bits.push(0);
      // Pad codewords 0xEC, 0x11
      const padBytes = [0xec, 0x11];
      let p = 0;
      while (bits.length < capBits) {
        pushBits(padBytes[p % 2], 8);
        p++;
      }

      const codewords = [];
      for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
        codewords.push(b);
      }

      // Split into blocks (short blocks first, then long blocks)
      const shortLen = Math.floor(dataCw / numBlocks);
      const longBlocks = dataCw % numBlocks;
      const shortBlocks = numBlocks - longBlocks;

      const dataBlocks = [];
      const ecBlocks = [];
      let offset = 0;
      for (let i = 0; i < numBlocks; i++) {
        const len = i < shortBlocks ? shortLen : shortLen + 1;
        const block = codewords.slice(offset, offset + len);
        offset += len;
        dataBlocks.push(block);
        ecBlocks.push(rsRemainder(block, ecPerBlock));
      }

      // Interleave data codewords, then EC codewords
      const finalCw = [];
      const maxDataLen = shortLen + (longBlocks > 0 ? 1 : 0);
      for (let i = 0; i < maxDataLen; i++) {
        for (let b = 0; b < numBlocks; b++) {
          if (i < dataBlocks[b].length) finalCw.push(dataBlocks[b][i]);
        }
      }
      for (let i = 0; i < ecPerBlock; i++) {
        for (let b = 0; b < numBlocks; b++) {
          finalCw.push(ecBlocks[b][i]);
        }
      }

      const outBits = [];
      for (const cw of finalCw) {
        for (let i = 7; i >= 0; i--) outBits.push((cw >> i) & 1);
      }
      return outBits;
    }

    function formatBits(mask) {
      // ECC Level L = 01
      const data = (0b01 << 3) | mask;
      let rem = data << 10;
      const poly = 0b10100110111;
      for (let i = 14; i >= 10; i--) {
        if ((rem >> i) & 1) rem ^= poly << (i - 10);
      }
      return ((data << 10) | rem) ^ 0b101010000010010;
    }

    function versionBits(version) {
      let rem = version << 12;
      const poly = 0b1111100100101;
      for (let i = 17; i >= 12; i--) {
        if ((rem >> i) & 1) rem ^= poly << (i - 12);
      }
      return (version << 12) | rem;
    }

    function buildMatrix(text) {
      const bytes = utf8Bytes(text);
      const version = pickVersion(bytes.length);
      const size = version * 4 + 17;
      const modules = Array.from({ length: size }, () => new Uint8Array(size));
      const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

      function setFunc(r, c, val) {
        if (r < 0 || r >= size || c < 0 || c >= size) return;
        modules[r][c] = val ? 1 : 0;
        isFunc[r][c] = 1;
      }

      // Finder patterns + separators
      function drawFinder(top, left) {
        for (let r = -1; r <= 7; r++) {
          for (let c = -1; c <= 7; c++) {
            const rr = top + r;
            const cc = left + c;
            if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
            const dist = Math.max(Math.abs(r - 3), Math.abs(c - 3));
            const dark = dist === 0 || dist === 1 || dist === 3;
            setFunc(rr, cc, dark && r >= 0 && r <= 6 && c >= 0 && c <= 6);
          }
        }
      }
      drawFinder(0, 0);
      drawFinder(0, size - 7);
      drawFinder(size - 7, 0);

      // Timing patterns
      for (let i = 8; i < size - 8; i++) {
        setFunc(6, i, i % 2 === 0);
        setFunc(i, 6, i % 2 === 0);
      }

      // Alignment patterns
      const pos = ALIGN_POS[version];
      for (const r of pos) {
        for (const c of pos) {
          if (isFunc[r][c]) continue;
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const dist = Math.max(Math.abs(dr), Math.abs(dc));
              setFunc(r + dr, c + dc, dist === 0 || dist === 2);
            }
          }
        }
      }

      // Dark module & reserve format info areas
      setFunc(size - 8, 8, 1);
      for (let i = 0; i < 9; i++) {
        if (!isFunc[8][i]) setFunc(8, i, 0);
        if (!isFunc[i][8]) setFunc(i, 8, 0);
      }
      for (let i = 0; i < 8; i++) {
        setFunc(8, size - 1 - i, 0);
        setFunc(size - 1 - i, 8, 0);
      }

      // Version info for V7+
      if (version >= 7) {
        const vb = versionBits(version);
        for (let i = 0; i < 18; i++) {
          const bit = (vb >> i) & 1;
          const r = Math.floor(i / 3);
          const c = size - 11 + (i % 3);
          setFunc(r, c, bit);
          setFunc(c, r, bit);
        }
      }

      // Place data bits in zigzag
      const bits = encodeData(bytes, version);
      let bitIdx = 0;
      let upward = true;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let step = 0; step < size; step++) {
          const r = upward ? size - 1 - step : step;
          for (let dx = 0; dx < 2; dx++) {
            const c = right - dx;
            if (!isFunc[r][c]) {
              modules[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
            }
          }
        }
        upward = !upward;
      }

      // Evaluate masks 0..7 and choose lowest penalty
      const maskFns = [
        (r, c) => (r + c) % 2 === 0,
        (r) => r % 2 === 0,
        (_, c) => c % 3 === 0,
        (r, c) => (r + c) % 3 === 0,
        (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
        (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
        (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
        (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
      ];

      let bestMask = 0;
      let bestScore = Infinity;
      let bestGrid = null;

      for (let m = 0; m < 8; m++) {
        const grid = modules.map((row) => Uint8Array.from(row));
        const fn = maskFns[m];
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            if (!isFunc[r][c] && fn(r, c)) grid[r][c] ^= 1;
          }
        }
        // Apply format bits
        const fb = formatBits(m);
        for (let i = 0; i <= 5; i++) grid[8][i] = (fb >> (14 - i)) & 1;
        grid[8][7] = (fb >> 8) & 1;
        grid[8][8] = (fb >> 7) & 1;
        grid[7][8] = (fb >> 6) & 1;
        for (let i = 9; i < 15; i++) grid[14 - i][8] = (fb >> (14 - i)) & 1;

        for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = (fb >> i) & 1;
        for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = (fb >> (14 - i)) & 1;
        grid[size - 8][8] = 1;

        // Simple penalty score (runs + 2x2 blocks + balance)
        let score = 0;
        let darkCount = 0;
        for (let r = 0; r < size; r++) {
          let run = 1;
          for (let c = 0; c < size; c++) {
            darkCount += grid[r][c];
            if (c > 0 && grid[r][c] === grid[r][c - 1]) {
              run++;
              if (run === 5) score += 3;
              else if (run > 5) score += 1;
            } else {
              run = 1;
            }
            if (r > 0 && c > 0) {
              const v = grid[r][c];
              if (v === grid[r - 1][c] && v === grid[r][c - 1] && v === grid[r - 1][c - 1]) {
                score += 3;
              }
            }
          }
        }
        for (let c = 0; c < size; c++) {
          let run = 1;
          for (let r = 1; r < size; r++) {
            if (grid[r][c] === grid[r - 1][c]) {
              run++;
              if (run === 5) score += 3;
              else if (run > 5) score += 1;
            } else {
              run = 1;
            }
          }
        }
        const pct = (darkCount * 100) / (size * size);
        score += Math.floor(Math.abs(pct - 50) / 5) * 10;

        if (score < bestScore) {
          bestScore = score;
          bestMask = m;
          bestGrid = grid;
        }
      }

      return { size, grid: bestGrid, version, mask: bestMask };
    }

    function toSVG(text, pixelSize = 200) {
      const { size, grid } = buildMatrix(text);
      const quiet = 3;
      const total = size + quiet * 2;
      let path = '';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (grid[r][c]) {
            path += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="QR Kod"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#111111"/></svg>`;
    }

    return { buildMatrix, toSVG };
  })();

  global.QuizShared = {
    isLocalFile,
    escapeHtml,
    formatClock,
    formatShortTime,
    formatRemaining,
    normalizeAnswer,
    clampInt,
    apiRequest,
    subscribeLive,
    QRGen
  };
})(window);
