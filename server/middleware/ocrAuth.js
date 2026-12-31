const crypto = require('crypto');

const COOKIE_NAME = 'ocr_session';
// Temporary dummy defaults requested for initial testing.
// Override in .env via OCR_USERNAME, OCR_PASSWORD, OCR_SESSION_SECRET, OCR_SESSION_TTL_MIN.
const OCR_USERNAME = String(process.env.OCR_USERNAME || 'admin').trim();
const OCR_PASSWORD = String(process.env.OCR_PASSWORD || 'ocr@2026');
const SESSION_TTL_MS = Math.max(5, Number(process.env.OCR_SESSION_TTL_MIN) || 30) * 60 * 1000;
const SESSION_SECRET = process.env.OCR_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 5 * 60 * 1000;
const failedByIp = new Map();

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str ?? ''), 'utf8').digest();
}

function safeEqualText(a, b) {
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

function signPayload(payloadB64) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function createToken(username) {
  const now = Date.now();
  const payload = { u: username, iat: now, exp: now + SESSION_TTL_MS };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return { token: `${payloadB64}.${sig}`, exp: payload.exp };
}

function getOcrSession(req) {
  const cookies = parseCookies(req.headers && req.headers.cookie);
  const raw = cookies[COOKIE_NAME];
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = signPayload(payloadB64);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!data || !data.u || !data.exp || Date.now() >= Number(data.exp)) return null;
    return { username: String(data.u), exp: Number(data.exp) };
  } catch {
    return null;
  }
}

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
}

function getLockStatus(ip) {
  const rec = failedByIp.get(ip);
  if (!rec) return null;
  if (Date.now() > rec.resetAt) {
    failedByIp.delete(ip);
    return null;
  }
  if (rec.count >= MAX_FAILED_ATTEMPTS) {
    return Math.max(1, Math.ceil((rec.resetAt - Date.now()) / 1000));
  }
  return null;
}

function recordFailedAttempt(ip) {
  const now = Date.now();
  const rec = failedByIp.get(ip);
  if (!rec || now > rec.resetAt) {
    failedByIp.set(ip, { count: 1, resetAt: now + LOCKOUT_WINDOW_MS });
  } else {
    rec.count += 1;
    if (rec.count >= MAX_FAILED_ATTEMPTS) {
      rec.resetAt = now + LOCKOUT_WINDOW_MS;
    }
  }
}

function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function requireOcrAuth(req, res, next) {
  res.locals.noStore = true;
  res.setHeader('Cache-Control', 'no-store');
  const session = getOcrSession(req);
  if (!session) {
    return res.status(401).json({
      success: false,
      error: 'OCR_AUTH_REQUIRED',
      message: 'Please sign in to access OCR Profit & Loss.'
    });
  }
  req.ocrUser = session;
  return next();
}

function handleOcrAuthStatus(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const session = getOcrSession(req);
  if (!session) {
    return res.json({ success: true, authenticated: false });
  }
  return res.json({
    success: true,
    authenticated: true,
    username: session.username,
    expiresInSec: Math.max(0, Math.floor((session.exp - Date.now()) / 1000))
  });
}

function handleOcrLogin(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const ip = getClientIp(req);
  const lockedSec = getLockStatus(ip);
  if (lockedSec !== null) {
    const mins = Math.ceil(lockedSec / 60);
    return res.status(429).json({
      success: false,
      error: 'TOO_MANY_ATTEMPTS',
      message: `Too many wrong attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const username = String(body.username || '').trim();
  const password = String(body.password || '');

  if (!username || !password) {
    return res.status(400).json({
      success: false,
      error: 'MISSING_CREDENTIALS',
      message: 'Enter both username and password.'
    });
  }

  const userOk = safeEqualText(username.toLowerCase(), OCR_USERNAME.toLowerCase());
  const passOk = safeEqualText(password, OCR_PASSWORD);
  if (!userOk || !passOk) {
    recordFailedAttempt(ip);
    const rec = failedByIp.get(ip);
    const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - (rec ? rec.count : 0));
    return res.status(401).json({
      success: false,
      error: 'INVALID_CREDENTIALS',
      message: remaining > 0
        ? `Invalid username or password (${remaining} attempt${remaining === 1 ? '' : 's'} left).`
        : 'Too many wrong attempts. Locked for 5 minutes.'
    });
  }

  failedByIp.delete(ip);
  const { token, exp } = createToken(OCR_USERNAME);
  setSessionCookie(res, token);
  return res.json({
    success: true,
    authenticated: true,
    username: OCR_USERNAME,
    expiresInSec: Math.max(0, Math.floor((exp - Date.now()) / 1000))
  });
}

function handleOcrLogout(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  clearSessionCookie(res);
  return res.json({ success: true, authenticated: false });
}

module.exports = {
  getOcrSession,
  requireOcrAuth,
  handleOcrAuthStatus,
  handleOcrLogin,
  handleOcrLogout
};
