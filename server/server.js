// Endpoint Manager – sync server.
// Stores each user's vault ONLY in encrypted form. The server never receives the master
// password or the encryption key: it gets a separate PBKDF2 "auth hash" for login and
// keeps only an scrypt hash of that. Zero npm dependencies (Node 18+).
//
// Env:
//   PORT          (default 8787)
//   HOST          (default 127.0.0.1 – put nginx/ALB with HTTPS in front)
//   DATA_DIR      (default ./data)
//   INVITE_CODE   required to create accounts (registration is closed if unset)

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const scrypt = promisify(crypto.scrypt);
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = path.resolve(process.env.DATA_DIR || "./data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const INVITE_CODE = process.env.INVITE_CODE || "";
const SESSION_DAYS = 30;
const MAX_BODY = 5 * 1024 * 1024;

// ---------- tiny JSON-file database (fine for a team; atomic writes) ----------

let db = { users: {}, sessions: {} };
let writing = Promise.resolve();

async function loadDb() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    db = JSON.parse(await fs.readFile(DB_FILE, "utf8"));
    db.users ||= {};
    db.sessions ||= {};
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    await saveDb();
  }
}

function saveDb() {
  writing = writing.then(async () => {
    const tmp = DB_FILE + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(db), { mode: 0o600 });
    await fs.rename(tmp, DB_FILE);
  });
  return writing;
}

// ---------- helpers ----------

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const USERNAME_RE = /^[a-z0-9._@-]{3,64}$/;
const AUTH_RE = /^[0-9a-f]{64}$/;

async function hashAuth(authHash, salt) {
  return (await scrypt(authHash, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1 })).toString("hex");
}

function validVault(v) {
  return (
    v && typeof v === "object" &&
    typeof v.salt === "string" && typeof v.iv === "string" && typeof v.data === "string" &&
    v.salt.length < 100 && v.iv.length < 100
  );
}

function newSession(username) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.sessions[sha256(token)] = { username, expires: Date.now() + SESSION_DAYS * 86400000 };
  return token;
}

function sessionUser(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!m) return null;
  const key = sha256(m[1]);
  const s = db.sessions[key];
  if (!s) return null;
  if (s.expires < Date.now()) {
    delete db.sessions[key];
    return null;
  }
  return db.users[s.username] ? { username: s.username, sessionKey: key } : null;
}

function pruneSessions() {
  const now = Date.now();
  for (const [k, s] of Object.entries(db.sessions)) if (s.expires < now) delete db.sessions[k];
}

// Brute-force protection: 10 failed logins per IP+username per 15 minutes.
const failures = new Map();
function tooManyFailures(key) {
  const f = failures.get(key);
  if (!f || f.reset < Date.now()) return false;
  return f.count >= 10;
}
function recordFailure(key) {
  const f = failures.get(key);
  if (!f || f.reset < Date.now()) failures.set(key, { count: 1, reset: Date.now() + 15 * 60000 });
  else f.count++;
}

function clientIp(req) {
  return (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress;
}

function cors(req, res) {
  const origin = req.headers.origin || "";
  if (/^(chrome|moz|edge)-extension:\/\//.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
}

function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Request too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

// ---------- routes ----------

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace(/\/+$/, "");

  if (req.method === "GET" && p === "/api/health") return send(res, 200, { ok: true });

  if (req.method === "POST" && p === "/api/register") {
    const { username: u, authHash, inviteCode } = await readBody(req);
    const username = String(u || "").trim().toLowerCase();
    if (!INVITE_CODE) return send(res, 403, { error: "Account creation is disabled on this server (INVITE_CODE not set)." });
    const rlKey = "reg|" + clientIp(req);
    if (tooManyFailures(rlKey)) return send(res, 429, { error: "Too many attempts. Try again in 15 minutes." });
    if (typeof inviteCode !== "string" || inviteCode.length !== INVITE_CODE.length ||
        !crypto.timingSafeEqual(Buffer.from(inviteCode), Buffer.from(INVITE_CODE))) {
      recordFailure(rlKey);
      return send(res, 403, { error: "Wrong invite code." });
    }
    if (!USERNAME_RE.test(username)) return send(res, 400, { error: "Username: 3–64 characters, letters, numbers, . _ @ - only." });
    if (!AUTH_RE.test(authHash || "")) return send(res, 400, { error: "Bad auth data." });
    if (db.users[username]) return send(res, 409, { error: "That username already exists. Use 'Connect' instead." });
    const salt = crypto.randomBytes(16).toString("hex");
    db.users[username] = {
      authSalt: salt,
      authHash: await hashAuth(authHash, salt),
      vault: null,
      version: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const token = newSession(username);
    await saveDb();
    console.log(new Date().toISOString(), "register", username);
    return send(res, 200, { token, version: 0, vault: null });
  }

  if (req.method === "POST" && p === "/api/login") {
    const { username: u, authHash } = await readBody(req);
    const username = String(u || "").trim().toLowerCase();
    const rlKey = clientIp(req) + "|" + username;
    if (tooManyFailures(rlKey)) return send(res, 429, { error: "Too many failed logins. Try again in 15 minutes." });
    const user = db.users[username];
    // Always do the scrypt work so response time doesn't reveal whether the user exists.
    const salt = user?.authSalt || "00".repeat(16);
    const h = await hashAuth(String(authHash || ""), salt);
    if (!user || !crypto.timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(user.authHash, "hex"))) {
      recordFailure(rlKey);
      return send(res, 401, { error: "Wrong username or master password." });
    }
    failures.delete(rlKey);
    pruneSessions();
    const token = newSession(username);
    await saveDb();
    return send(res, 200, { token, version: user.version, vault: user.vault });
  }

  // ----- everything below needs a session -----
  const s = sessionUser(req);
  if (!s) return send(res, 401, { error: "Not signed in or session expired." });
  const user = db.users[s.username];

  if (req.method === "GET" && p === "/api/vault") {
    return send(res, 200, { version: user.version, vault: user.vault, updatedAt: user.updatedAt });
  }

  if (req.method === "PUT" && p === "/api/vault") {
    const { vault, baseVersion } = await readBody(req);
    if (!validVault(vault)) return send(res, 400, { error: "Invalid vault data." });
    if (baseVersion !== user.version) {
      // Someone else (another computer) saved first: client must merge and retry.
      return send(res, 409, { error: "Conflict", version: user.version, vault: user.vault });
    }
    user.vault = vault;
    user.version += 1;
    user.updatedAt = Date.now();
    await saveDb();
    return send(res, 200, { version: user.version });
  }

  if (req.method === "POST" && p === "/api/change-auth") {
    // Called after the master password changes. Signs out every other computer.
    const { authHash } = await readBody(req);
    if (!AUTH_RE.test(authHash || "")) return send(res, 400, { error: "Bad auth data." });
    user.authSalt = crypto.randomBytes(16).toString("hex");
    user.authHash = await hashAuth(authHash, user.authSalt);
    for (const [k, sess] of Object.entries(db.sessions)) if (sess.username === s.username && k !== s.sessionKey) delete db.sessions[k];
    await saveDb();
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && p === "/api/logout") {
    delete db.sessions[s.sessionKey];
    await saveDb();
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: "Not found" });
}

const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  try {
    await route(req, res);
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : "Server error" });
  }
});

await loadDb();
server.listen(PORT, HOST, () => {
  console.log(`Endpoint Manager sync server on http://${HOST}:${PORT}  (data: ${DB_FILE})`);
  if (!INVITE_CODE) console.log("INVITE_CODE is not set: new accounts can't be created.");
});
