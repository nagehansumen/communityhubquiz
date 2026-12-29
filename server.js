'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PIN = (process.env.ADMIN_PIN || 'hub2026').trim();
const DEFAULT_TABLE_COUNT = clampInt(Number(process.env.TABLE_COUNT) || 30, 1, 100);
const MIN_RETENTION_HOURS = 5;
const MAX_RETENTION_HOURS = 8;
const DEFAULT_RETENTION_HOURS = clampInt(
  Number(process.env.RETENTION_HOURS) || 6,
  MIN_RETENTION_HOURS,
  MAX_RETENTION_HOURS
);

const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'session.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function clampInt(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function generateSessionId() {
  const d = new Date();
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex');
  return `ch-${ymd}-${rand}`;
}

function createFreshSession(retentionHours = DEFAULT_RETENTION_HOURS, tableCount = DEFAULT_TABLE_COUNT) {
  const now = Date.now();
  const safeHours = clampInt(retentionHours, MIN_RETENTION_HOURS, MAX_RETENTION_HOURS);
  return {
    sessionId: generateSessionId(),
    venueName: 'Community Hub',
    tableCount: clampInt(tableCount, 1, 100),
    createdAt: now,
    retentionHours: safeHours,
    expiresAt: now + safeHours * 3600 * 1000,
    version: 1,
    currentQuestion: 1,
    questionOpen: true,
    questions: {
      '1': {
        number: 1,
        label: '',
        answerKey: '',
        points: 1,
        openedAt: now,
        lockedAt: null
      }
    },
    tables: {},
    answers: {}
  };
}

let session = loadSession();
const sseClients = new Set();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function saveSession() {
  ensureDataDir();
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(session, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

function purgeExpiredIfNeeded() {
  if (Date.now() >= session.expiresAt) {
    console.log(`[TTL] Oturum (${session.sessionId}) ${session.retentionHours} saatlik süresini doldurdu, veriler otomatik siliniyor.`);
    try {
      if (fs.existsSync(DATA_FILE)) fs.unlinkSync(DATA_FILE);
    } catch (err) {
      console.error('[TTL] Eski veri dosyası silinirken hata:', err.message);
    }
    session = createFreshSession(session.retentionHours, session.tableCount);
    saveSession();
    broadcastUpdate('session_expired');
    return true;
  }
  return false;
}

function loadSession() {
  ensureDataDir();
  if (fs.existsSync(DATA_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed.expiresAt === 'number' && Date.now() < parsed.expiresAt) {
        return parsed;
      }
      console.log('[TTL] Diskteki oturum süresi dolmuş, siliniyor.');
      fs.unlinkSync(DATA_FILE);
    } catch (err) {
      console.error('[Storage] Veri dosyası okunamadı, yeni oturum başlatılıyor:', err.message);
    }
  }
  const fresh = createFreshSession();
  session = fresh;
  saveSession();
  return fresh;
}

function broadcastUpdate(reason = 'update') {
  session.version = (session.version || 0) + 1;
  const payload = JSON.stringify({
    type: reason,
    version: session.version,
    sessionId: session.sessionId,
    currentQuestion: session.currentQuestion,
    questionOpen: session.questionOpen,
    expiresAt: session.expiresAt
  });
  for (const res of sseClients) {
    try {
      res.write(`event: update\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Check TTL every 60 seconds
setInterval(() => {
  purgeExpiredIfNeeded();
}, 60 * 1000).unref();

// SSE heartbeat every 25 seconds to keep mobile connections alive
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25 * 1000).unref();

function buildGuestState(tableNumber) {
  const qKey = String(session.currentQuestion);
  const activeQ = session.questions[qKey] || {
    number: session.currentQuestion,
    label: '',
    points: 1
  };

  const tablesSummary = {};
  for (const [k, t] of Object.entries(session.tables)) {
    tablesSummary[k] = {
      number: t.number,
      teamName: t.teamName
    };
  }

  const myAnswers = {};
  if (tableNumber >= 1 && tableNumber <= session.tableCount) {
    for (const ans of Object.values(session.answers)) {
      if (ans.tableNumber === tableNumber) {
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
    sessionId: session.sessionId,
    venueName: session.venueName,
    tableCount: session.tableCount,
    retentionHours: session.retentionHours,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    version: session.version,
    currentQuestion: session.currentQuestion,
    questionOpen: session.questionOpen,
    activeQuestion: {
      number: activeQ.number,
      label: activeQ.label || '',
      points: activeQ.points || 1,
      openedAt: activeQ.openedAt || null,
      lockedAt: activeQ.lockedAt || null
    },
    tables: tablesSummary,
    myAnswers,
    serverNow: Date.now()
  };
}

function buildAdminState() {
  return {
    ...session,
    serverNow: Date.now()
  };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isAdminAuthorized(req) {
  const pin = (req.headers['x-admin-pin'] || '').toString().trim();
  return pin === ADMIN_PIN;
}

function sanitizeText(input, maxLen = 280) {
  return String(input || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function ensureQuestion(num) {
  const key = String(num);
  if (!session.questions[key]) {
    session.questions[key] = {
      number: num,
      label: '',
      answerKey: '',
      points: 1,
      openedAt: Date.now(),
      lockedAt: null
    };
  }
  return session.questions[key];
}

function serveStatic(req, res, pathname) {
  let relPath = pathname;
  if (relPath === '/' || relPath === '') relPath = '/index.html';
  else if (relPath === '/admin' || relPath === '/admin/') relPath = '/admin.html';

  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Sayfa bulunamadı');
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  purgeExpiredIfNeeded();

  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    // Server-Sent Events stream
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(
        `event: connected\ndata: ${JSON.stringify({
          sessionId: session.sessionId,
          version: session.version
        })}\n\n`
      );
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // Health check
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        sessionId: session.sessionId,
        retentionHours: session.retentionHours,
        expiresAt: session.expiresAt
      });
    }

    // Guest state
    if (req.method === 'GET' && pathname === '/api/state') {
      const tableNum = Number(urlObj.searchParams.get('table')) || 0;
      return sendJson(res, 200, buildGuestState(tableNum));
    }

    // Join / register table
    if (req.method === 'POST' && pathname === '/api/table/join') {
      const body = await readBody(req);
      const tableNumber = Number(body.tableNumber);
      const teamName = sanitizeText(body.teamName, 48);

      if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > session.tableCount) {
        return sendJson(res, 400, { error: `Geçerli bir masa numarası seçin (1-${session.tableCount}).` });
      }
      if (!teamName) {
        return sendJson(res, 400, { error: 'Lütfen bir takım adı yazın.' });
      }

      const key = String(tableNumber);
      const existing = session.tables[key];
      session.tables[key] = {
        number: tableNumber,
        teamName,
        joinedAt: existing ? existing.joinedAt : Date.now(),
        updatedAt: Date.now()
      };
      saveSession();
      broadcastUpdate('table_joined');
      return sendJson(res, 200, { ok: true, table: session.tables[key], state: buildGuestState(tableNumber) });
    }

    // Submit / update guest answer
    if (req.method === 'POST' && pathname === '/api/answer') {
      const body = await readBody(req);
      const tableNumber = Number(body.tableNumber);
      const questionNumber = Number(body.questionNumber || session.currentQuestion);
      const text = sanitizeText(body.text, 280);
      const providedTeam = sanitizeText(body.teamName, 48);

      if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > session.tableCount) {
        return sendJson(res, 400, { error: 'Geçersiz masa numarası.' });
      }
      if (!session.questionOpen) {
        return sendJson(res, 409, { error: 'Bu soru için cevap süresi kapandı.' });
      }
      if (questionNumber !== session.currentQuestion) {
        return sendJson(res, 409, { error: `Şu an aktif soru Soru ${session.currentQuestion}.` });
      }
      if (!text) {
        return sendJson(res, 400, { error: 'Lütfen cevabınızı yazın.' });
      }

      const tableKey = String(tableNumber);
      if (!session.tables[tableKey]) {
        session.tables[tableKey] = {
          number: tableNumber,
          teamName: providedTeam || `Masa ${tableNumber}`,
          joinedAt: Date.now(),
          updatedAt: Date.now()
        };
      } else if (providedTeam && providedTeam !== session.tables[tableKey].teamName) {
        session.tables[tableKey].teamName = providedTeam;
        session.tables[tableKey].updatedAt = Date.now();
      }

      const teamName = session.tables[tableKey].teamName;
      const ansId = `${questionNumber}:${tableNumber}`;
      const now = Date.now();
      const prev = session.answers[ansId];

      if (prev) {
        const revisions = Array.isArray(prev.revisions) ? prev.revisions.slice(-19) : [];
        if (prev.text !== text) {
          revisions.push({ text, at: now });
        }
        session.answers[ansId] = {
          ...prev,
          teamName,
          text,
          updatedAt: now,
          revisions,
          // Reset grade to pending if answer changed after being graded
          status: prev.text !== text ? 'pending' : prev.status,
          points: prev.text !== text ? 0 : prev.points,
          gradedAt: prev.text !== text ? null : prev.gradedAt
        };
      } else {
        session.answers[ansId] = {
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

      saveSession();
      broadcastUpdate('answer_submitted');
      return sendJson(res, 200, {
        ok: true,
        answer: session.answers[ansId],
        state: buildGuestState(tableNumber)
      });
    }

    // Admin login check
    if (req.method === 'POST' && pathname === '/api/admin/auth') {
      const body = await readBody(req);
      const pin = String(body.pin || '').trim();
      if (pin !== ADMIN_PIN) {
        return sendJson(res, 401, { error: 'Moderatör kodu hatalı.' });
      }
      return sendJson(res, 200, { ok: true, state: buildAdminState() });
    }

    // Admin protected routes
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdminAuthorized(req)) {
        return sendJson(res, 401, { error: 'Yetkisiz erişim. Moderatör kodunu girin.' });
      }

      if (req.method === 'GET' && pathname === '/api/admin/state') {
        return sendJson(res, 200, buildAdminState());
      }

      if (req.method === 'POST' && pathname === '/api/admin/question') {
        const body = await readBody(req);
        const action = body.action;

        if (action === 'next') {
          const nextNum = session.currentQuestion + 1;
          session.currentQuestion = nextNum;
          session.questionOpen = true;
          const q = ensureQuestion(nextNum);
          q.label = sanitizeText(body.label || '', 160);
          q.answerKey = sanitizeText(body.answerKey || '', 160);
          q.points = clampInt(Number(body.points) || 1, 1, 10);
          q.openedAt = Date.now();
          q.lockedAt = null;
          saveSession();
          broadcastUpdate('question_next');
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        if (action === 'goto') {
          const target = clampInt(Number(body.questionNumber) || 1, 1, 200);
          session.currentQuestion = target;
          ensureQuestion(target);
          if (typeof body.open === 'boolean') {
            session.questionOpen = body.open;
          }
          saveSession();
          broadcastUpdate('question_goto');
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        if (action === 'toggleLock') {
          const open = Boolean(body.open);
          session.questionOpen = open;
          const q = ensureQuestion(session.currentQuestion);
          q.lockedAt = open ? null : Date.now();
          saveSession();
          broadcastUpdate(open ? 'question_opened' : 'question_locked');
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        if (action === 'updateMeta') {
          const target = clampInt(Number(body.questionNumber) || session.currentQuestion, 1, 200);
          const q = ensureQuestion(target);
          if (typeof body.label === 'string') q.label = sanitizeText(body.label, 160);
          if (typeof body.answerKey === 'string') q.answerKey = sanitizeText(body.answerKey, 160);
          if (body.points !== undefined) {
            const newPts = clampInt(Number(body.points) || 1, 1, 10);
            q.points = newPts;
            // Update already-marked correct answers for this question
            for (const ans of Object.values(session.answers)) {
              if (ans.questionNumber === target && ans.status === 'correct') {
                ans.points = newPts;
              }
            }
          }
          saveSession();
          broadcastUpdate('question_meta');
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        return sendJson(res, 400, { error: 'Geçersiz soru işlemi.' });
      }

      if (req.method === 'POST' && pathname === '/api/admin/grade') {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [];
        const status = body.status;
        if (!['correct', 'wrong', 'pending'].includes(status)) {
          return sendJson(res, 400, { error: 'Geçersiz değerlendirme durumu.' });
        }

        const now = Date.now();
        let updated = 0;
        for (const id of ids) {
          const ans = session.answers[String(id)];
          if (!ans) continue;
          const q = ensureQuestion(ans.questionNumber);
          ans.status = status;
          if (status === 'correct') {
            ans.points =
              body.points !== undefined && Number.isFinite(Number(body.points))
                ? clampInt(Number(body.points), 0, 20)
                : q.points || 1;
          } else {
            ans.points = 0;
          }
          ans.gradedAt = status === 'pending' ? null : now;
          updated++;
        }

        saveSession();
        broadcastUpdate('answers_graded');
        return sendJson(res, 200, { ok: true, updated, state: buildAdminState() });
      }

      if (req.method === 'POST' && pathname === '/api/admin/session') {
        const body = await readBody(req);
        const action = body.action;

        if (action === 'setRetention') {
          const hours = clampInt(Number(body.retentionHours), MIN_RETENTION_HOURS, MAX_RETENTION_HOURS);
          session.retentionHours = hours;
          session.expiresAt = session.createdAt + hours * 3600 * 1000;
          if (Date.now() >= session.expiresAt) {
            purgeExpiredIfNeeded();
          } else {
            saveSession();
            broadcastUpdate('retention_updated');
          }
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        if (action === 'reset') {
          const hours = clampInt(
            Number(body.retentionHours) || session.retentionHours,
            MIN_RETENTION_HOURS,
            MAX_RETENTION_HOURS
          );
          const tableCount = clampInt(Number(body.tableCount) || session.tableCount, 1, 100);
          session = createFreshSession(hours, tableCount);
          saveSession();
          broadcastUpdate('session_reset');
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        if (action === 'renameTable') {
          const tableNumber = Number(body.tableNumber);
          const teamName = sanitizeText(body.teamName, 48);
          if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > session.tableCount) {
            return sendJson(res, 400, { error: 'Geçersiz masa numarası.' });
          }
          const key = String(tableNumber);
          session.tables[key] = {
            number: tableNumber,
            teamName: teamName || `Masa ${tableNumber}`,
            joinedAt: session.tables[key]?.joinedAt || Date.now(),
            updatedAt: Date.now()
          };
          for (const ans of Object.values(session.answers)) {
            if (ans.tableNumber === tableNumber) {
              ans.teamName = session.tables[key].teamName;
            }
          }
          saveSession();
          broadcastUpdate('table_renamed');
          return sendJson(res, 200, { ok: true, state: buildAdminState() });
        }

        return sendJson(res, 400, { error: 'Geçersiz oturum işlemi.' });
      }
    }

    // Static assets
    if (req.method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Endpoint bulunamadı.' });
  } catch (err) {
    console.error('[Server Error]', err);
    sendJson(res, 400, { error: err.message || 'İstek işlenemedi.' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`\n✨ Community Hub Quiz Night sunucusu hazır!`);
    console.log(`   Misafir ekranı : http://localhost:${PORT}/`);
    console.log(`   Moderatör paneli: http://localhost:${PORT}/admin (Kod: ${ADMIN_PIN})`);
    console.log(`   Veri saklama    : ${session.retentionHours} saat (Otomatik silinme: ${new Date(session.expiresAt).toLocaleTimeString('tr-TR')})\n`);
  });
}

module.exports = { server, createFreshSession, purgeExpiredIfNeeded };
