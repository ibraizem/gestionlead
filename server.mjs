import { createServer as createHttpServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const scrypt = promisify(scryptCallback);
const ROOT = dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = 'wave_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const PASSWORD_MIN_LENGTH = 8;

const DEFAULT_STATUSES = [
  ['sale', 'Vente', '#138a63', 'final', 1],
  ['callback', 'Rappel', '#315efb', 'retry', 1],
  ['refusal', 'Refus : Pas intéressé', '#c34d55', 'final', 1],
  ['too_expensive', 'Refus : Trop cher', '#c34d55', 'final', 1],
  ['bad_target', 'Hors cible', '#c77918', 'final', 1],
  ['wrong_number', 'Faux numéro', '#7a6fb0', 'final', 1],
  ['out_of_service', 'Hors service', '#7a6fb0', 'final', 0],
  ['do_not_call', 'Ne pas contacter', '#7a6fb0', 'final', 0],
  ['voicemail', 'Répondeur', '#8a94a6', 'retry', 0],
  ['no_answer', 'Pas de réponse', '#8a94a6', 'retry', 0]
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function passwordHash(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  const [algorithm, saltHex, hashHex] = String(encoded).split('$');
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function validEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function cleanText(value, maxLength = 500) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function normalizePhone(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = `32${digits.slice(1)}`;
  if (digits.length < 6 || digits.length > 15) return '';
  return `+${digits}`;
}

function statusCode(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

function createDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'agent')),
      password_hash TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      csrf_token TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS statuses (
      code TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      color TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('final', 'retry')),
      connected INTEGER NOT NULL CHECK (connected IN (0, 1)),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      position INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL DEFAULT '',
      status_code TEXT REFERENCES statuses(code),
      callback_at INTEGER,
      assigned_to TEXT REFERENCES users(id),
      received_at INTEGER NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS leads_assigned ON leads(assigned_to, received_at);
    CREATE INDEX IF NOT EXISTS leads_callback ON leads(callback_at);
    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES users(id),
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      status_code TEXT REFERENCES statuses(code),
      substatus TEXT NOT NULL DEFAULT '',
      comment TEXT NOT NULL DEFAULT '',
      cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1))
    );
    CREATE INDEX IF NOT EXISTS calls_lead_time ON calls(lead_id, started_at);
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_call_per_lead ON calls(lead_id) WHERE finished_at IS NULL;
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notes_lead_time ON notes(lead_id, created_at);
    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
  `);
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'must_change_password')) {
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1))');
  }
  for (const [code, label, color, kind, connected] of DEFAULT_STATUSES) {
    db.prepare(`
      INSERT OR IGNORE INTO statuses (code, label, color, kind, connected, active, position)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run(code, label, color, kind, connected, DEFAULT_STATUSES.findIndex((row) => row[0] === code));
  }
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('phone_scheme', 'tel')").run();
  return db;
}

function safeUser(row) {
  return {
    id: row.id, email: row.email, name: row.name, role: row.role,
    mustChangePassword: Boolean(row.must_change_password)
  };
}

function audit(db, actorId, action, entityType, entityId, details = {}) {
  db.prepare(`
    INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), actorId, action, entityType, entityId, JSON.stringify(details), Date.now());
}

function transaction(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function leadAccess(db, user, leadId) {
  const lead = db.prepare(`
    SELECT l.*, s.label AS status_label, s.kind AS status_kind, s.connected AS status_connected,
      s.color AS status_color, u.name AS assigned_name
    FROM leads l
    LEFT JOIN statuses s ON s.code = l.status_code
    LEFT JOIN users u ON u.id = l.assigned_to
    WHERE l.id = ?
  `).get(leadId);
  if (!lead) throw new HttpError(404, 'Lead introuvable.');
  if (user.role === 'agent' && lead.assigned_to !== user.id) throw new HttpError(404, 'Lead introuvable.');
  return lead;
}

function serializeLead(db, row) {
  const calls = db.prepare(`
    SELECT c.id, c.actor_id, c.started_at, c.finished_at, c.status_code, c.substatus, c.comment, c.cancelled, u.name AS actor_name,
      s.label AS status_label, s.color AS status_color, s.connected AS status_connected
    FROM calls c
    JOIN users u ON u.id = c.actor_id
    LEFT JOIN statuses s ON s.code = c.status_code
    WHERE c.lead_id = ?
    ORDER BY c.started_at DESC
  `).all(row.id);
  const notes = db.prepare(`
    SELECT n.id, n.body, n.created_at, u.name AS actor_name
    FROM notes n JOIN users u ON u.id = n.actor_id
    WHERE n.lead_id = ? ORDER BY n.created_at DESC
  `).all(row.id);
  let data = {};
  try {
    data = JSON.parse(row.data_json || '{}');
  } catch {
    data = {};
  }
  return {
    id: row.id,
    n: row.name,
    p: row.phone,
    e: row.email,
    st: row.status_code || '',
    statusLabel: row.status_label || '',
    statusKind: row.status_kind || '',
    statusConnected: Boolean(row.status_connected),
    statusColor: row.status_color || '',
    rb: row.callback_at || 0,
    ag: row.assigned_to || '',
    agentName: row.assigned_name || '',
    ts: new Date(row.received_at).toISOString(),
    updatedAt: row.updated_at,
    data,
    calls: calls.map((call) => ({
      id: call.id,
      actorId: call.actor_id,
      t: call.started_at,
      e: call.finished_at || 0,
      cancelled: Boolean(call.cancelled),
      s: call.status_code || '',
      statusLabel: call.status_label || (call.finished_at ? 'Appel interrompu' : 'Appel en cours'),
      color: call.status_color || '',
      connected: Boolean(call.status_connected),
      sr: call.substatus,
      c: call.comment,
      by: call.actor_name
    })),
    notes
  };
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const index = part.indexOf('=');
    if (index < 0) return ['', ''];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'La requête est trop volumineuse.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Corps JSON invalide.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Le corps JSON doit être un objet.');
  return body;
}

function requireRole(user, ...roles) {
  if (!roles.includes(user.role)) throw new HttpError(403, 'Action non autorisée.');
}

async function createApp({ dbPath = process.env.DB_PATH || resolve(ROOT, '.data/gestionlead.sqlite') } = {}) {
  if (dbPath !== ':memory:') await mkdir(dirname(dbPath), { recursive: true });
  const db = createDatabase(dbPath);
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const email = normalizeEmail(process.env.BOOTSTRAP_ADMIN_EMAIL);
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
    if (!validEmail(email) || password.length < PASSWORD_MIN_LENGTH) {
      db.close();
      throw new Error(`Première installation : définissez BOOTSTRAP_ADMIN_EMAIL et BOOTSTRAP_ADMIN_PASSWORD (au moins ${PASSWORD_MIN_LENGTH} caractères).`);
    }
  }
  const failedLogins = new Map();
  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const send = (status, data, headers = {}) => {
      const body = Buffer.from(JSON.stringify(data));
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
        ...headers
      });
      res.end(body);
    };
    const cookieOptions = `Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/The_Wave_Pilotage_Appels.html')) {
        const html = await readFile(resolve(ROOT, 'The_Wave_Pilotage_Appels.html'));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': html.length,
          'Cache-Control': 'no-cache',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'same-origin',
          'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
        });
        return res.end(html);
      }
      if (req.method === 'GET' && url.pathname === '/app.js') {
        const js = await readFile(resolve(ROOT, 'public/app.js'));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': js.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        return res.end(js);
      }

      const cookies = parseCookies(req.headers.cookie);
      const sessionToken = cookies[SESSION_COOKIE];
      let session = null;
      if (sessionToken) {
        session = db.prepare(`
          SELECT sessions.token_hash, sessions.csrf_token, sessions.expires_at,
            users.id, users.email, users.name, users.role, users.active, users.must_change_password
          FROM sessions JOIN users ON users.id = sessions.user_id
          WHERE sessions.token_hash = ? AND sessions.expires_at > ?
        `).get(hash(sessionToken), Date.now()) || null;
        if (!session || !session.active) {
          if (sessionToken) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(sessionToken));
          session = null;
        }
      }
      const user = session ? safeUser(session) : null;

      if (req.method === 'GET' && url.pathname === '/api/session') {
        return send(200, { user, csrf: session?.csrf_token || '' });
      }

      if (req.method === 'POST' && url.pathname === '/api/login') {
        verifyOrigin(req);
        const body = await readJson(req);
        const email = normalizeEmail(body.email);
        const key = `${req.socket.remoteAddress || 'unknown'}:${email}`;
        const attempts = failedLogins.get(key);
        if (attempts && attempts.blockedUntil > Date.now()) throw new HttpError(429, 'Trop de tentatives. Réessayez dans quelques minutes.');
        const row = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND active = 1').get(email);
        const valid = row ? await verifyPassword(String(body.password || ''), row.password_hash) : false;
        if (!valid) {
          const current = failedLogins.get(key) || { count: 0, blockedUntil: 0 };
          current.count += 1;
          if (current.count >= 5) {
            current.count = 0;
            current.blockedUntil = Date.now() + 15 * 60 * 1000;
          }
          failedLogins.set(key, current);
          throw new HttpError(401, 'Adresse e-mail ou mot de passe incorrect.');
        }
        failedLogins.delete(key);
        const token = randomBytes(32).toString('base64url');
        const csrf = randomBytes(32).toString('base64url');
        const expiresAt = Date.now() + SESSION_TTL_MS;
        db.prepare('INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at) VALUES (?, ?, ?, ?)')
          .run(hash(token), csrf, row.id, expiresAt);
        return send(200, { user: safeUser(row), csrf }, { 'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieOptions}` });
      }

      if (!user || !session) throw new HttpError(401, 'Connectez-vous pour continuer.');

      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        verifyOrigin(req);
        if (req.headers['x-csrf-token'] !== session.csrf_token) throw new HttpError(403, 'Jeton de sécurité invalide. Rechargez la page.');
      }

      if (req.method === 'POST' && url.pathname === '/api/logout') {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(session.token_hash);
        return send(200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}` });
      }

      if (session.must_change_password && !(req.method === 'POST' && url.pathname === '/api/me/password')) {
        throw new HttpError(403, 'Vous devez choisir un nouveau mot de passe avant de continuer.');
      }

      if (req.method === 'GET' && url.pathname === '/api/leads') {
        const rows = user.role === 'agent'
          ? db.prepare('SELECT l.*, s.label AS status_label, s.kind AS status_kind, s.connected AS status_connected, s.color AS status_color, u.name AS assigned_name FROM leads l LEFT JOIN statuses s ON s.code=l.status_code LEFT JOIN users u ON u.id=l.assigned_to WHERE l.assigned_to=? ORDER BY COALESCE(l.callback_at, l.received_at), l.received_at DESC').all(user.id)
          : db.prepare('SELECT l.*, s.label AS status_label, s.kind AS status_kind, s.connected AS status_connected, s.color AS status_color, u.name AS assigned_name FROM leads l LEFT JOIN statuses s ON s.code=l.status_code LEFT JOIN users u ON u.id=l.assigned_to ORDER BY COALESCE(l.callback_at, l.received_at), l.received_at DESC').all();
        return send(200, rows.map((row) => serializeLead(db, row)));
      }

      if (req.method === 'GET' && url.pathname === '/api/statuses') {
        const rows = user.role === 'admin'
          ? db.prepare('SELECT code,label,color,kind,connected,active,position FROM statuses ORDER BY position,label').all()
          : db.prepare('SELECT code,label,color,kind,connected,active,position FROM statuses WHERE active=1 ORDER BY position,label').all();
        return send(200, rows.map((row) => ({ ...row, connected: Boolean(row.connected), active: Boolean(row.active) })));
      }

      if (req.method === 'GET' && url.pathname === '/api/overview') {
        requireRole(user, 'manager', 'admin');
        const totals = db.prepare(`
          SELECT COUNT(*) AS total,
            SUM(CASE WHEN l.assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned,
            SUM(CASE WHEN l.callback_at IS NOT NULL AND l.callback_at <= ? THEN 1 ELSE 0 END) AS callbacks_due
          FROM leads l
        `).get(Date.now());
        const byStatus = db.prepare(`
          SELECT COALESCE(s.label, 'Nouveau') AS label, COUNT(*) AS total
          FROM leads l LEFT JOIN statuses s ON s.code=l.status_code GROUP BY l.status_code ORDER BY total DESC
        `).all();
        const agents = db.prepare(`
          SELECT u.id, u.name,
            (SELECT COUNT(*) FROM leads l WHERE l.assigned_to=u.id) AS assigned,
            (SELECT COUNT(*) FROM leads l LEFT JOIN statuses s ON s.code=l.status_code
              WHERE l.assigned_to=u.id AND (l.status_code IS NULL OR s.kind='retry')) AS open,
            (SELECT COUNT(*) FROM calls c WHERE c.actor_id=u.id AND c.finished_at IS NOT NULL AND c.cancelled=0) AS calls,
            (SELECT COUNT(*) FROM calls c WHERE c.actor_id=u.id AND c.status_code='sale') AS sales
          FROM users u WHERE u.role='agent' AND u.active=1 ORDER BY u.name COLLATE NOCASE
        `).all();
        const callCount = db.prepare('SELECT COUNT(*) AS total FROM calls WHERE finished_at IS NOT NULL AND cancelled=0').get().total;
        return send(200, { ...totals, total: totals.total || 0, unassigned: totals.unassigned || 0, callbacks_due: totals.callbacks_due || 0, byStatus, agents, calls: callCount });
      }

      if (req.method === 'GET' && url.pathname === '/api/settings') {
        return send(200, { phoneScheme: db.prepare("SELECT value FROM settings WHERE key='phone_scheme'").get()?.value || 'tel' });
      }

      if (req.method === 'GET' && url.pathname === '/api/users') {
        requireRole(user, 'admin');
        return send(200, db.prepare('SELECT id,email,name,role,active,created_at FROM users ORDER BY name COLLATE NOCASE').all().map((row) => ({ ...row, active: Boolean(row.active) })));
      }

      if (req.method === 'GET' && url.pathname === '/api/agents') {
        requireRole(user, 'manager', 'admin');
        return send(200, db.prepare("SELECT id,name FROM users WHERE role='agent' AND active=1 ORDER BY name COLLATE NOCASE").all());
      }

      if (req.method === 'POST' && url.pathname === '/api/users') {
        requireRole(user, 'admin');
        const body = await readJson(req);
        const email = normalizeEmail(body.email);
        const name = cleanText(body.name, 100);
        const role = String(body.role || '');
        if (!validEmail(email) || !name || !['admin', 'manager', 'agent'].includes(role)) {
          throw new HttpError(400, 'Vérifiez le nom, l’adresse e-mail et le rôle.');
        }
        const id = randomUUID();
        const tempPassword = randomBytes(12).toString('base64url');
        try {
          db.prepare('INSERT INTO users (id,email,name,role,password_hash,must_change_password,created_at) VALUES (?,?,?,?,?,1,?)')
            .run(id, email, name, role, await passwordHash(tempPassword), Date.now());
        } catch (error) {
          if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
          throw error;
        }
        audit(db, user.id, 'user.create', 'user', id, { role });
        return send(201, { id, tempPassword });
      }

      const userMatch = url.pathname.match(/^\/api\/users\/([0-9a-f-]{36})$/i);
      if (req.method === 'PATCH' && userMatch) {
        requireRole(user, 'admin');
        const body = await readJson(req);
        const target = db.prepare('SELECT * FROM users WHERE id=?').get(userMatch[1]);
        if (!target) throw new HttpError(404, 'Compte introuvable.');
        const name = body.name === undefined ? target.name : cleanText(body.name, 100);
        const role = body.role === undefined ? target.role : String(body.role);
        const active = body.active === undefined ? Boolean(target.active) : Boolean(body.active);
        const resetPassword = body.resetPassword === true;
        if (!name || !['admin', 'manager', 'agent'].includes(role)) throw new HttpError(400, 'Nom ou rôle invalide.');
        if (target.id === user.id && (!active || role !== 'admin')) throw new HttpError(400, 'Vous ne pouvez pas désactiver ou rétrograder votre propre compte administrateur.');
        if (target.id === user.id && resetPassword) throw new HttpError(400, 'Utilisez « Mon compte » pour changer votre propre mot de passe.');
        if (resetPassword && !active) throw new HttpError(400, 'Activez ce compte avant de générer un accès temporaire.');
        if (target.role === 'admin' && target.active && (!active || role !== 'admin')) {
          const others = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='admin' AND active=1 AND id<>?").get(target.id).count;
          if (others < 1) throw new HttpError(400, 'Il doit rester au moins un administrateur actif.');
        }
        const tempPassword = resetPassword ? randomBytes(12).toString('base64url') : '';
        const digest = tempPassword ? await passwordHash(tempPassword) : target.password_hash;
        db.prepare('UPDATE users SET name=?,role=?,active=?,password_hash=?,must_change_password=? WHERE id=?')
          .run(name, role, active ? 1 : 0, digest, tempPassword ? 1 : target.must_change_password, target.id);
        if (!active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(target.id);
        else if (tempPassword) db.prepare('DELETE FROM sessions WHERE user_id=?').run(target.id);
        audit(db, user.id, 'user.update', 'user', target.id, { role, active });
        return send(200, { ok: true, ...(tempPassword ? { tempPassword } : {}) });
      }

      if (req.method === 'POST' && url.pathname === '/api/me/password') {
        const body = await readJson(req);
        const row = db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id);
        const password = String(body.password || '');
        if (password.length < PASSWORD_MIN_LENGTH) throw new HttpError(400, `Le nouveau mot de passe doit comporter au moins ${PASSWORD_MIN_LENGTH} caractères.`);
        if (!session.must_change_password && !await verifyPassword(String(body.currentPassword || ''), row.password_hash)) {
          throw new HttpError(400, 'Le mot de passe actuel est incorrect.');
        }
        if (await verifyPassword(password, row.password_hash)) throw new HttpError(400, 'Choisissez un mot de passe différent de l’actuel.');
        db.prepare('UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?').run(await passwordHash(password), user.id);
        db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(user.id, session.token_hash);
        audit(db, user.id, 'user.password', 'user', user.id);
        return send(200, { ok: true });
      }

      if (req.method === 'PUT' && url.pathname === '/api/statuses') {
        requireRole(user, 'admin');
        const body = await readJson(req);
        if (!Array.isArray(body.statuses) || body.statuses.length > 40) throw new HttpError(400, 'Liste de statuts invalide.');
        const codes = new Set();
        const update = db.prepare('UPDATE statuses SET label=?,color=?,kind=?,connected=?,active=?,position=? WHERE code=?');
        const insert = db.prepare('INSERT INTO statuses (code,label,color,kind,connected,active,position) VALUES (?,?,?,?,?,?,?)');
        transaction(db, () => {
          for (const [index, item] of body.statuses.entries()) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'Un statut contient des informations invalides.');
            const code = statusCode(item.code);
            const label = cleanText(item.label, 60);
            const color = /^#[0-9a-f]{6}$/i.test(item.color) ? item.color : '';
            const kind = String(item.kind || '');
            if (!code || !label || !color || !['final', 'retry'].includes(kind) || codes.has(code)) throw new HttpError(400, 'Un statut contient des informations invalides ou un code en double.');
            codes.add(code);
            const connected = item.connected ? 1 : 0;
            const active = item.active === false ? 0 : 1;
            const result = update.run(label, color, kind, connected, active, index, code);
            if (!result.changes) insert.run(code, label, color, kind, connected, active, index);
          }
          for (const old of db.prepare('SELECT code FROM statuses').all()) {
            if (!codes.has(old.code)) {
              const referencedLeads = db.prepare('SELECT COUNT(*) AS count FROM leads WHERE status_code=?').get(old.code).count;
              const referencedCalls = db.prepare('SELECT COUNT(*) AS count FROM calls WHERE status_code=?').get(old.code).count;
              const referenced = referencedLeads + referencedCalls;
              if (referenced) throw new HttpError(400, `Le statut "${old.code}" est utilisé par des leads; désactivez-le au lieu de le supprimer.`);
              db.prepare('DELETE FROM statuses WHERE code=?').run(old.code);
            }
          }
        });
        audit(db, user.id, 'statuses.update', 'settings', 'statuses');
        return send(200, { ok: true });
      }

      if (req.method === 'PUT' && url.pathname === '/api/settings') {
        requireRole(user, 'admin');
        const body = await readJson(req);
        const phoneScheme = ['tel', 'sip', 'callto', 'none'].includes(body.phoneScheme) ? body.phoneScheme : '';
        if (!phoneScheme) throw new HttpError(400, 'Type de lien d’appel invalide.');
        db.prepare("INSERT INTO settings (key,value) VALUES ('phone_scheme',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(phoneScheme);
        audit(db, user.id, 'settings.update', 'settings', 'phone_scheme', { phoneScheme });
        return send(200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/leads/import') {
        requireRole(user, 'manager', 'admin');
        const body = await readJson(req);
        if (!Array.isArray(body.leads) || body.leads.length > 1000) throw new HttpError(400, 'L’import doit contenir au maximum 1 000 leads.');
        const agents = new Map(db.prepare("SELECT id,name FROM users WHERE role='agent' AND active=1").all().map((row) => [row.name.toLowerCase(), row.id]));
        const insert = db.prepare(`
          INSERT OR IGNORE INTO leads (id,name,phone,email,assigned_to,received_at,data_json,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?)
        `);
        let imported = 0;
        let duplicates = 0;
        transaction(db, () => {
          for (const item of body.leads) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'Une ligne de l’import est invalide.');
            const phone = normalizePhone(item.phone);
            if (!phone) {
              duplicates += 1;
              continue;
            }
            const existing = db.prepare('SELECT id FROM leads WHERE phone=?').get(phone);
            if (existing) {
              duplicates += 1;
              continue;
            }
            const assignedTo = agents.get(cleanText(item.agentName, 100).toLowerCase()) || null;
            const receivedAt = Number.isFinite(Date.parse(item.receivedAt)) ? Date.parse(item.receivedAt) : Date.now();
            const data = item.data && typeof item.data === 'object' && !Array.isArray(item.data) ? item.data : {};
            const result = insert.run(randomUUID(), cleanText(item.name, 200), phone, cleanText(item.email, 254), assignedTo,
              receivedAt, JSON.stringify(data), Date.now(), Date.now());
            imported += result.changes;
            if (result.changes) audit(db, user.id, 'lead.import', 'lead', db.prepare('SELECT id FROM leads WHERE phone=?').get(phone).id);
            else duplicates += 1;
          }
        });
        return send(201, { imported, duplicates });
      }

      const assignMatch = url.pathname.match(/^\/api\/leads\/([0-9a-f-]{36})\/assign$/i);
      if (req.method === 'POST' && assignMatch) {
        requireRole(user, 'manager', 'admin');
        const body = await readJson(req);
        const lead = leadAccess(db, user, assignMatch[1]);
        const agentId = body.agentId || null;
        if (agentId && !db.prepare("SELECT id FROM users WHERE id=? AND role='agent' AND active=1").get(agentId)) {
          throw new HttpError(400, 'Choisissez un compte agent actif.');
        }
        transaction(db, () => {
          db.prepare('UPDATE leads SET assigned_to=?,updated_at=? WHERE id=?').run(agentId, Date.now(), lead.id);
          audit(db, user.id, 'lead.assign', 'lead', lead.id, { from: lead.assigned_to, to: agentId });
        });
        return send(200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/leads/distribute') {
        requireRole(user, 'manager', 'admin');
        const agents = db.prepare("SELECT id FROM users WHERE role='agent' AND active=1").all().map((row) => row.id);
        if (!agents.length) throw new HttpError(400, 'Créez au moins un compte agent actif avant la répartition.');
        const distribute = transaction(db, () => {
          const loads = new Map(agents.map((id) => [id, db.prepare(`
            SELECT COUNT(*) AS count FROM leads l LEFT JOIN statuses s ON s.code=l.status_code
            WHERE l.assigned_to=? AND (l.status_code IS NULL OR s.kind='retry')
          `).get(id).count]));
          const leads = db.prepare(`
            SELECT l.id FROM leads l LEFT JOIN statuses s ON s.code=l.status_code
            WHERE l.assigned_to IS NULL AND (l.status_code IS NULL OR s.kind='retry')
            ORDER BY l.received_at,l.id
          `).all();
          for (const lead of leads) {
            const agentId = [...loads].sort((a, b) => a[1] - b[1] || agents.indexOf(a[0]) - agents.indexOf(b[0]))[0][0];
            db.prepare('UPDATE leads SET assigned_to=?,updated_at=? WHERE id=? AND assigned_to IS NULL')
              .run(agentId, Date.now(), lead.id);
            loads.set(agentId, loads.get(agentId) + 1);
            audit(db, user.id, 'lead.assign', 'lead', lead.id, { to: agentId, method: 'auto' });
          }
          return leads.length;
        });
        return send(200, { assigned: distribute });
      }

      const callStartMatch = url.pathname.match(/^\/api\/leads\/([0-9a-f-]{36})\/calls\/start$/i);
      if (req.method === 'POST' && callStartMatch) {
        const lead = leadAccess(db, user, callStartMatch[1]);
        if (lead.status_code && lead.status_kind === 'final') throw new HttpError(409, 'Ce lead est clôturé et ne peut plus être appelé.');
        const id = randomUUID();
        const startedAt = Date.now();
        try {
          transaction(db, () => {
            const activeCall = db.prepare('SELECT id FROM calls WHERE lead_id=? AND finished_at IS NULL').get(lead.id);
            if (activeCall) throw new HttpError(409, 'Un appel est déjà en cours pour ce lead.');
            db.prepare('INSERT INTO calls (id,lead_id,actor_id,started_at) VALUES (?,?,?,?)').run(id, lead.id, user.id, startedAt);
            audit(db, user.id, 'call.start', 'call', id, { leadId: lead.id });
          });
        } catch (error) {
          if (String(error.message).includes('one_open_call_per_lead')) throw new HttpError(409, 'Un appel est déjà en cours pour ce lead.');
          throw error;
        }
        return send(201, { id, startedAt });
      }

      const callFinishMatch = url.pathname.match(/^\/api\/leads\/([0-9a-f-]{36})\/calls\/([0-9a-f-]{36})\/finish$/i);
      if (req.method === 'POST' && callFinishMatch) {
        const lead = leadAccess(db, user, callFinishMatch[1]);
        const body = await readJson(req);
        const code = statusCode(body.statusCode);
        const status = db.prepare('SELECT * FROM statuses WHERE code=? AND active=1').get(code);
        if (!status) throw new HttpError(400, 'Choisissez un statut actif.');
        const callbackAt = body.callbackAt === null || body.callbackAt === undefined || body.callbackAt === '' ? null : Number(body.callbackAt);
        if (status.kind === 'retry' && (!Number.isFinite(callbackAt) || callbackAt <= Date.now())) {
          throw new HttpError(400, 'Choisissez une date de rappel située dans le futur.');
        }
        const substatus = cleanText(body.substatus, 100);
        const comment = cleanText(body.comment, 2000);
        const callId = callFinishMatch[2];
        transaction(db, () => {
          const call = db.prepare('SELECT * FROM calls WHERE id=? AND lead_id=?').get(callId, lead.id);
          if (!call) throw new HttpError(404, 'Appel introuvable.');
          if (call.actor_id !== user.id) throw new HttpError(403, 'Seul l’agent ayant démarré cet appel peut le clôturer.');
          if (call.finished_at) throw new HttpError(409, 'Cet appel a déjà été clôturé.');
          const now = Date.now();
          db.prepare('UPDATE calls SET finished_at=?,status_code=?,substatus=?,comment=? WHERE id=? AND finished_at IS NULL')
            .run(now, code, substatus, comment, callId);
          db.prepare('UPDATE leads SET status_code=?,callback_at=?,updated_at=? WHERE id=?')
            .run(code, status.kind === 'retry' ? callbackAt : null, now, lead.id);
          audit(db, user.id, 'call.finish', 'call', callId, { leadId: lead.id, statusCode: code });
        });
        return send(200, { ok: true });
      }

      const callCancelMatch = url.pathname.match(/^\/api\/leads\/([0-9a-f-]{36})\/calls\/([0-9a-f-]{36})\/cancel$/i);
      if (req.method === 'POST' && callCancelMatch) {
        const lead = leadAccess(db, user, callCancelMatch[1]);
        transaction(db, () => {
          const call = db.prepare('SELECT * FROM calls WHERE id=? AND lead_id=?').get(callCancelMatch[2], lead.id);
          if (!call) throw new HttpError(404, 'Appel introuvable.');
          if (call.actor_id !== user.id) throw new HttpError(403, 'Seul l’agent ayant démarré cet appel peut l’interrompre.');
          if (call.finished_at) throw new HttpError(409, 'Cet appel est déjà clôturé.');
          db.prepare('UPDATE calls SET finished_at=?,cancelled=1 WHERE id=? AND finished_at IS NULL').run(Date.now(), call.id);
          audit(db, user.id, 'call.cancel', 'call', call.id, { leadId: lead.id });
        });
        return send(200, { ok: true });
      }

      const noteMatch = url.pathname.match(/^\/api\/leads\/([0-9a-f-]{36})\/notes$/i);
      if (req.method === 'POST' && noteMatch) {
        const lead = leadAccess(db, user, noteMatch[1]);
        const body = await readJson(req);
        const text = cleanText(body.body, 2000);
        if (!text) throw new HttpError(400, 'La note ne peut pas être vide.');
        const id = randomUUID();
        const createdAt = Date.now();
        db.prepare('INSERT INTO notes (id,lead_id,actor_id,body,created_at) VALUES (?,?,?,?,?)').run(id, lead.id, user.id, text, createdAt);
        audit(db, user.id, 'note.create', 'note', id, { leadId: lead.id });
        return send(201, { id, createdAt, actorName: user.name, body: text });
      }

      throw new HttpError(404, 'Route introuvable.');
    } catch (error) {
      if (error instanceof HttpError) return send(error.status, { error: error.message });
      console.error('Erreur serveur:', error);
      return send(500, { error: 'Une erreur serveur est survenue.' });
    }
  });

  if (userCount === 0) {
    const email = normalizeEmail(process.env.BOOTSTRAP_ADMIN_EMAIL);
    const name = cleanText(process.env.BOOTSTRAP_ADMIN_NAME || 'Administrateur', 100);
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
    const digest = await passwordHash(password);
    db.prepare('INSERT INTO users (id,email,name,role,password_hash,must_change_password,created_at) VALUES (?,?,?,\'admin\',?,1,?)')
      .run(randomUUID(), email, name, digest, Date.now());
  }

  return { server, db };
}

function verifyOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new HttpError(403, 'Origine de requête invalide.');
  }
  if (parsed.host.toLowerCase() !== String(req.headers.host || '').toLowerCase()) {
    throw new HttpError(403, 'Origine de requête non autorisée.');
  }
}

async function recoverAdmin({ dbPath = process.env.DB_PATH || resolve(ROOT, '.data/gestionlead.sqlite'), email, name = 'Administrateur' }) {
  const normalizedEmail = normalizeEmail(email);
  if (!validEmail(normalizedEmail)) throw new Error('Adresse e-mail invalide.');
  await mkdir(dirname(dbPath), { recursive: true });
  const db = createDatabase(dbPath);
  try {
    const existing = db.prepare('SELECT id,role FROM users WHERE email=? COLLATE NOCASE').get(normalizedEmail);
    if (existing && existing.role !== 'admin') throw new Error('Cette adresse correspond à un compte non administrateur.');
    const anyAdmin = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='admin'").get().count > 0;
    if (!existing && anyAdmin) throw new Error('Compte administrateur introuvable. Vérifiez l’adresse e-mail saisie.');
    const id = existing?.id || randomUUID();
    const tempPassword = randomBytes(12).toString('base64url');
    const digest = await passwordHash(tempPassword);
    transaction(db, () => {
      if (existing) {
        db.prepare('UPDATE users SET password_hash=?,must_change_password=1,active=1 WHERE id=?').run(digest, id);
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      } else {
        db.prepare('INSERT INTO users (id,email,name,role,password_hash,must_change_password,active,created_at) VALUES (?,?,?,\'admin\',?,1,1,?)')
          .run(id, normalizedEmail, cleanText(name, 100) || 'Administrateur', digest, Date.now());
      }
      audit(db, id, existing ? 'user.password_recovery' : 'user.bootstrap', 'user', id);
    });
    return { created: !existing, email: normalizedEmail, tempPassword };
  } finally {
    db.close();
  }
}

async function runAdminRecovery() {
  const dbPath = process.env.DB_PATH || resolve(ROOT, '.data/gestionlead.sqlite');
  await mkdir(dirname(dbPath), { recursive: true });
  const db = createDatabase(dbPath);
  const admins = db.prepare("SELECT name,email FROM users WHERE role='admin' ORDER BY email").all();
  db.close();

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let email;
  let name = 'Administrateur';
  try {
    if (admins.length) {
      console.log('Comptes administrateur existants :');
      admins.forEach((admin) => console.log(`- ${admin.name} <${admin.email}>`));
      const defaultEmail = admins.length === 1 ? admins[0].email : '';
      email = (await terminal.question(`Adresse à réinitialiser${defaultEmail ? ` [${defaultEmail}]` : ''} : `)).trim() || defaultEmail;
    } else {
      console.log('Aucun compte administrateur trouvé. Création du premier compte.');
      email = (await terminal.question('Adresse e-mail : ')).trim();
      name = (await terminal.question('Nom affiché [Administrateur] : ')).trim() || 'Administrateur';
    }
  } finally {
    terminal.close();
  }

  const result = await recoverAdmin({ dbPath, email, name });
  console.log(result.created ? `Compte administrateur créé : ${result.email}` : `Accès temporaire créé pour : ${result.email}`);
  console.log(`Mot de passe temporaire (à usage unique) : ${result.tempPassword}`);
  console.log('Copiez-le maintenant : il ne sera pas affiché une seconde fois. Le changement est obligatoire à la première connexion.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--admin-recover') {
  runAdminRecovery().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { server } = await createApp();
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || '127.0.0.1';
    server.listen(port, host, () => console.log(`GestionLead disponible sur http://${host}:${port}`));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

export { createApp, recoverAdmin };
