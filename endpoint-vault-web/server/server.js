// Endpoint Vault – role-based web application for shared application logins.
// Node 22.13+ only, no npm packages.
//
// Env: PORT (8080), HOST (0.0.0.0), DATA_DIR (./data), VAULT_KEY (optional 64 hex),
//      COOKIE_SECURE=1 to force Secure cookies (automatic behind HTTPS proxies that set X-Forwarded-Proto).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, encrypt, decrypt, hashPassword, verifyPassword, sha256, randomToken } from "./db.js";

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const SESSION_HOURS = 12;
const LAUNCH_SECONDS = 120;
const ROLES = ["admin", "developer", "tester"];

// ---------- helpers ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, "Request too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const clientIp = (req) => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "";
const isHttps = (req) => process.env.COOKIE_SECURE === "1" || req.headers["x-forwarded-proto"] === "https";

function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))])
  );
}

function audit(user, action, target = "", req = null) {
  db.prepare("INSERT INTO audit (at, user_id, username, action, target, ip) VALUES (?,?,?,?,?,?)").run(
    Date.now(), user?.id ?? null, user?.username ?? null, action, target, req ? clientIp(req) : ""
  );
}

const str = (v, max = 500) => String(v ?? "").trim().slice(0, max);

function normalizeUrl(u) {
  u = str(u, 2000);
  if (!u) fail(400, "URL is required.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = "https://" + u;
  let parsed;
  try {
    parsed = new URL(u);
  } catch {
    fail(400, "That URL doesn't look valid.");
  }
  if (!/^https?:$/.test(parsed.protocol)) fail(400, "Only http:// and https:// URLs are allowed.");
  return parsed.toString();
}

// ---------- auth ----------

const loginFailures = new Map();
function rateLimited(key) {
  const f = loginFailures.get(key);
  return f && f.reset > Date.now() && f.count >= 8;
}
function recordFailure(key) {
  const f = loginFailures.get(key);
  if (!f || f.reset < Date.now()) loginFailures.set(key, { count: 1, reset: Date.now() + 15 * 60000 });
  else f.count++;
}

function currentUser(req) {
  const token = cookies(req).ev_session;
  if (!token) return null;
  const row = db
    .prepare(`SELECT u.*, s.expires, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`)
    .get(sha256(token));
  if (!row || row.expires < Date.now() || !row.active) return null;
  return row;
}

function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active, mustChange: !!u.must_change, createdAt: u.created_at, lastLogin: u.last_login };
}

function sessionCookie(req, token, maxAge) {
  return `ev_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${isHttps(req) ? "; Secure" : ""}`;
}

function validatePassword(pw) {
  if (typeof pw !== "string" || pw.length < 8) fail(400, "Password must be at least 8 characters.");
  if (pw.length > 200) fail(400, "Password is too long.");
}

// ---------- endpoint visibility (RBAC) ----------

// Returns the user's level for an endpoint: 'admin' | 'owner' | 'view' | 'use' | null
function levelFor(user, ep) {
  if (user.role === "admin") return "admin";
  if (ep.owner_id === user.id) return "owner";
  const row = db
    .prepare(`SELECT MAX(level) AS level FROM access WHERE endpoint_id = ? AND subject IN (?, ?)`)
    .get(ep.id, `user:${user.id}`, `role:${user.role}`);
  return row?.level || null;
}

const canEdit = (lvl) => lvl === "admin" || lvl === "owner";
const canReveal = (lvl) => lvl === "admin" || lvl === "owner" || lvl === "view";

function getEndpointFor(user, id) {
  const ep = db.prepare("SELECT * FROM endpoints WHERE id = ?").get(Number(id));
  if (!ep) fail(404, "Endpoint not found.");
  const lvl = levelFor(user, ep);
  if (!lvl) fail(404, "Endpoint not found.");
  return { ep, lvl };
}

function accessList(endpointId) {
  return db.prepare("SELECT subject, level FROM access WHERE endpoint_id = ? ORDER BY subject").all(endpointId);
}

function endpointJson(ep, lvl, isAdmin) {
  const owner = db.prepare("SELECT id, name, username FROM users WHERE id = ?").get(ep.owner_id);
  return {
    id: ep.id,
    name: ep.name,
    group: ep.grp,
    url: ep.url,
    username: ep.username,
    hasPassword: !!ep.password_enc,
    autoSubmit: !!ep.auto_submit,
    extraHosts: ep.extra_hosts ? ep.extra_hosts.split(",").filter(Boolean) : [],
    notes: ep.notes,
    owner: owner ? { id: owner.id, name: owner.name, username: owner.username } : null,
    level: lvl,
    canEdit: canEdit(lvl),
    canReveal: canReveal(lvl),
    createdAt: ep.created_at,
    updatedAt: ep.updated_at,
    ...(isAdmin ? { access: accessList(ep.id) } : {}),
  };
}

function endpointInput(body) {
  const extra = (Array.isArray(body.extraHosts) ? body.extraHosts : String(body.extraHosts || "").split(","))
    .map((h) => str(h, 200).toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
  const name = str(body.name, 200);
  if (!name) fail(400, "Name is required.");
  return {
    name,
    grp: str(body.group, 80),
    url: normalizeUrl(body.url),
    username: str(body.username, 300),
    auto_submit: body.autoSubmit ? 1 : 0,
    extra_hosts: extra.join(","),
    notes: str(body.notes, 2000),
  };
}

// ---------- routes ----------

const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
  routes.push({ method, re, keys, handler, opts });
};

// First run: create the first admin.
route("GET", "/api/setup", () => ({ needsSetup: db.prepare("SELECT COUNT(*) AS n FROM users").get().n === 0 }), { public: true });

route("POST", "/api/setup", async (req, res) => {
  if (db.prepare("SELECT COUNT(*) AS n FROM users").get().n > 0) fail(409, "Setup is already done.");
  const b = await readJson(req);
  const username = str(b.username, 64).toLowerCase();
  if (!/^[a-z0-9._@-]{3,64}$/.test(username)) fail(400, "Username: 3–64 letters, numbers, . _ @ -");
  validatePassword(b.password);
  const r = db.prepare("INSERT INTO users (username, name, role, pass_hash, created_at) VALUES (?,?,?,?,?)").run(
    username, str(b.name, 100) || username, "admin", hashPassword(b.password), Date.now()
  );
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(r.lastInsertRowid);
  audit(user, "setup.admin_created", username, req);
  return startSession(req, res, user);
}, { public: true });

function startSession(req, res, user) {
  const token = randomToken();
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires) VALUES (?,?,?)").run(sha256(token), user.id, Date.now() + SESSION_HOURS * 3600000);
  db.prepare("UPDATE users SET last_login = ? WHERE id = ?").run(Date.now(), user.id);
  db.prepare("DELETE FROM sessions WHERE expires < ?").run(Date.now());
  send(res, 200, { user: publicUser(user) }, { "Set-Cookie": sessionCookie(req, token, SESSION_HOURS * 3600) });
}

route("POST", "/api/login", async (req, res) => {
  const b = await readJson(req);
  const username = str(b.username, 64).toLowerCase();
  const key = clientIp(req) + "|" + username;
  if (rateLimited(key)) fail(429, "Too many failed attempts. Try again in 15 minutes.");
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  const ok = verifyPassword(b.password || "", user?.pass_hash); // always runs scrypt (timing)
  if (!user || !ok || !user.active) {
    recordFailure(key);
    audit(user || { username }, "login.failed", username, req);
    fail(401, user && ok && !user.active ? "This account is disabled. Contact your admin." : "Wrong username or password.");
  }
  loginFailures.delete(key);
  audit(user, "login", "", req);
  startSession(req, res, user);
}, { public: true });

route("POST", "/api/logout", (req, res, { user }) => {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(user.token_hash);
  audit(user, "logout", "", req);
  send(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(req, "", 0) });
});

route("GET", "/api/me", (req, res, { user }) => ({ user: publicUser(user) }));

route("POST", "/api/me/password", async (req, res, { user }) => {
  const b = await readJson(req);
  if (!verifyPassword(b.currentPassword || "", user.pass_hash)) fail(400, "Current password is wrong.");
  validatePassword(b.newPassword);
  db.prepare("UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?").run(hashPassword(b.newPassword), user.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").run(user.id, user.token_hash);
  audit(user, "password.changed", "", req);
  return { ok: true };
});

// ----- endpoints -----

route("GET", "/api/endpoints", (req, res, { user }) => {
  const isAdmin = user.role === "admin";
  const rows = isAdmin
    ? db.prepare("SELECT * FROM endpoints ORDER BY name COLLATE NOCASE").all()
    : db
        .prepare(
          `SELECT * FROM endpoints e WHERE e.owner_id = ? OR EXISTS
             (SELECT 1 FROM access a WHERE a.endpoint_id = e.id AND a.subject IN (?, ?))
           ORDER BY name COLLATE NOCASE`
        )
        .all(user.id, `user:${user.id}`, `role:${user.role}`);
  const lastUsed = Object.fromEntries(
    db.prepare(`SELECT target, MAX(at) AS at FROM audit WHERE user_id = ? AND action = 'endpoint.open' GROUP BY target`).all(user.id).map((r) => [r.target, r.at])
  );
  return {
    endpoints: rows.map((ep) => ({ ...endpointJson(ep, levelFor(user, ep), isAdmin), lastUsed: lastUsed[`#${ep.id}`] || null })),
  };
});

route("POST", "/api/endpoints", async (req, res, { user }) => {
  const b = await readJson(req);
  const e = endpointInput(b);
  const now = Date.now();
  const r = db
    .prepare(`INSERT INTO endpoints (name, grp, url, username, password_enc, auto_submit, extra_hosts, notes, owner_id, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(e.name, e.grp, e.url, e.username, encrypt(b.password || ""), e.auto_submit, e.extra_hosts, e.notes, user.id, now, now);
  if (user.role === "admin" && Array.isArray(b.access)) setAccess(r.lastInsertRowid, b.access);
  audit(user, "endpoint.create", `#${r.lastInsertRowid} ${e.name}`, req);
  const ep = db.prepare("SELECT * FROM endpoints WHERE id = ?").get(r.lastInsertRowid);
  return { endpoint: endpointJson(ep, levelFor(user, ep), user.role === "admin") };
});

route("PUT", "/api/endpoints/:id", async (req, res, { user, params }) => {
  const { ep, lvl } = getEndpointFor(user, params.id);
  if (!canEdit(lvl)) fail(403, "You can't edit this endpoint.");
  const b = await readJson(req);
  const e = endpointInput(b);
  // password: undefined = keep, string = replace
  const pwEnc = typeof b.password === "string" ? encrypt(b.password) : ep.password_enc;
  db.prepare(`UPDATE endpoints SET name=?, grp=?, url=?, username=?, password_enc=?, auto_submit=?, extra_hosts=?, notes=?, updated_at=? WHERE id=?`).run(
    e.name, e.grp, e.url, e.username, pwEnc, e.auto_submit, e.extra_hosts, e.notes, Date.now(), ep.id
  );
  if (user.role === "admin" && Array.isArray(b.access)) setAccess(ep.id, b.access);
  audit(user, typeof b.password === "string" ? "endpoint.update+password" : "endpoint.update", `#${ep.id} ${e.name}`, req);
  const fresh = db.prepare("SELECT * FROM endpoints WHERE id = ?").get(ep.id);
  return { endpoint: endpointJson(fresh, levelFor(user, fresh), user.role === "admin") };
});

route("DELETE", "/api/endpoints/:id", (req, res, { user, params }) => {
  const { ep, lvl } = getEndpointFor(user, params.id);
  if (!canEdit(lvl)) fail(403, "You can't delete this endpoint.");
  db.prepare("DELETE FROM endpoints WHERE id = ?").run(ep.id);
  audit(user, "endpoint.delete", `#${ep.id} ${ep.name}`, req);
  return { ok: true };
});

route("POST", "/api/endpoints/:id/reveal", (req, res, { user, params }) => {
  const { ep, lvl } = getEndpointFor(user, params.id);
  if (!canReveal(lvl)) fail(403, "You have 'use only' access: the password can't be shown. Use Open & sign in.");
  audit(user, "endpoint.reveal", `#${ep.id}`, req);
  return { username: ep.username, password: decrypt(ep.password_enc) };
});

// Creates a one-time token the autofill helper exchanges for the credentials.
route("POST", "/api/endpoints/:id/launch", (req, res, { user, params }) => {
  const { ep } = getEndpointFor(user, params.id);
  const token = randomToken();
  db.prepare("DELETE FROM launch_tokens WHERE expires < ?").run(Date.now());
  db.prepare("INSERT INTO launch_tokens (token_hash, endpoint_id, user_id, expires) VALUES (?,?,?,?)").run(
    sha256(token), ep.id, user.id, Date.now() + LAUNCH_SECONDS * 1000
  );
  audit(user, "endpoint.open", `#${ep.id}`, req);
  return { token, url: ep.url, extraHosts: ep.extra_hosts ? ep.extra_hosts.split(",") : [] };
});

// Called by the helper (no cookie; the single-use token is the credential).
route("POST", "/api/launch/redeem", async (req) => {
  const b = await readJson(req);
  const row = db.prepare("SELECT * FROM launch_tokens WHERE token_hash = ?").get(sha256(String(b.token || "")));
  if (!row) fail(404, "Launch link expired or already used.");
  db.prepare("DELETE FROM launch_tokens WHERE token_hash = ?").run(row.token_hash);
  if (row.expires < Date.now()) fail(410, "Launch link expired. Click the endpoint again.");
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND active = 1").get(row.user_id);
  if (!user) fail(403, "Account disabled.");
  const { ep } = getEndpointFor(user, row.endpoint_id); // access re-checked at use time
  audit(user, "endpoint.autofill", `#${ep.id}`, req);
  return {
    name: ep.name,
    url: ep.url,
    username: ep.username,
    password: decrypt(ep.password_enc),
    autoSubmit: !!ep.auto_submit,
    extraHosts: ep.extra_hosts ? ep.extra_hosts.split(",") : [],
  };
}, { public: true, crossOrigin: true });

// ----- access control (admin) -----

function setAccess(endpointId, list) {
  const clean = [];
  for (const a of list) {
    const subject = String(a.subject || "");
    const level = a.level === "view" ? "view" : "use";
    if (/^role:(developer|tester)$/.test(subject)) clean.push([subject, level]);
    else if (/^user:\d+$/.test(subject) && db.prepare("SELECT 1 FROM users WHERE id = ?").get(Number(subject.slice(5)))) clean.push([subject, level]);
  }
  db.prepare("DELETE FROM access WHERE endpoint_id = ?").run(endpointId);
  const ins = db.prepare("INSERT OR REPLACE INTO access (endpoint_id, subject, level) VALUES (?,?,?)");
  for (const [s, l] of clean) ins.run(endpointId, s, l);
}

route("PUT", "/api/endpoints/:id/access", async (req, res, { user, params }) => {
  const { ep } = getEndpointFor(user, params.id);
  const b = await readJson(req);
  setAccess(ep.id, Array.isArray(b.access) ? b.access : []);
  audit(user, "endpoint.access", `#${ep.id} ${ep.name}: ${accessList(ep.id).map((a) => `${a.subject}=${a.level}`).join(", ") || "none"}`, req);
  return { access: accessList(ep.id) };
}, { admin: true });

// ----- users (admin) -----

route("GET", "/api/users", () => ({
  users: db.prepare("SELECT * FROM users ORDER BY role, name COLLATE NOCASE").all().map((u) => ({
    ...publicUser(u),
    endpointCount: db.prepare("SELECT COUNT(*) AS n FROM endpoints WHERE owner_id = ?").get(u.id).n,
  })),
}), { admin: true });

route("POST", "/api/users", async (req, res, { user }) => {
  const b = await readJson(req);
  const username = str(b.username, 64).toLowerCase();
  if (!/^[a-z0-9._@-]{3,64}$/.test(username)) fail(400, "Username: 3–64 letters, numbers, . _ @ -");
  if (!ROLES.includes(b.role)) fail(400, "Pick a role.");
  validatePassword(b.password);
  if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) fail(409, "That username already exists.");
  const r = db.prepare("INSERT INTO users (username, name, role, pass_hash, must_change, created_at) VALUES (?,?,?,?,1,?)").run(
    username, str(b.name, 100) || username, b.role, hashPassword(b.password), Date.now()
  );
  audit(user, "user.create", `${username} (${b.role})`, req);
  return { user: publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(r.lastInsertRowid)) };
}, { admin: true });

function activeAdminCount() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
}

route("PUT", "/api/users/:id", async (req, res, { user, params }) => {
  const target = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
  if (!target) fail(404, "User not found.");
  const b = await readJson(req);
  const role = b.role ?? target.role;
  const active = b.active === undefined ? target.active : b.active ? 1 : 0;
  if (!ROLES.includes(role)) fail(400, "Invalid role.");
  const losingAdmin = target.role === "admin" && target.active && (role !== "admin" || !active);
  if (losingAdmin && activeAdminCount() <= 1) fail(400, "There must be at least one active admin.");
  db.prepare("UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?").run(str(b.name ?? target.name, 100) || target.username, role, active, target.id);
  if (!active) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(target.id);
  audit(user, "user.update", `${target.username}: role=${role}, active=${!!active}`, req);
  return { user: publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(target.id)) };
}, { admin: true });

route("POST", "/api/users/:id/reset-password", async (req, res, { user, params }) => {
  const target = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
  if (!target) fail(404, "User not found.");
  const b = await readJson(req);
  validatePassword(b.password);
  db.prepare("UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?").run(hashPassword(b.password), target.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(target.id);
  audit(user, "user.reset_password", target.username, req);
  return { ok: true };
}, { admin: true });

route("DELETE", "/api/users/:id", (req, res, { user, params }) => {
  const target = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
  if (!target) fail(404, "User not found.");
  if (target.id === user.id) fail(400, "You can't delete your own account.");
  if (target.role === "admin" && target.active && activeAdminCount() <= 1) fail(400, "There must be at least one active admin.");
  // Their endpoints move to the admin who deletes them, so nothing is lost.
  db.prepare("UPDATE endpoints SET owner_id = ? WHERE owner_id = ?").run(user.id, target.id);
  db.prepare("DELETE FROM access WHERE subject = ?").run(`user:${target.id}`);
  db.prepare("DELETE FROM users WHERE id = ?").run(target.id);
  audit(user, "user.delete", target.username, req);
  return { ok: true };
}, { admin: true });

// ----- audit (admin) -----

route("GET", "/api/audit", (req) => {
  const url = new URL(req.url, "http://x");
  const limit = Math.min(1000, Number(url.searchParams.get("limit")) || 300);
  const rows = db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(limit);
  const names = Object.fromEntries(db.prepare("SELECT id, name FROM endpoints").all().map((e) => [`#${e.id}`, e.name]));
  return { audit: rows.map((r) => ({ ...r, targetName: names[r.target] || null })) };
}, { admin: true });

// ---------- static files ----------

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".zip": "application/zip", ".json": "application/json" };

function serveStatic(req, res, pathname) {
  let file = path.join(PUBLIC_DIR, path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, ""));
  if (!file.startsWith(PUBLIC_DIR)) file = PUBLIC_DIR;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, "index.html"); // SPA
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
    "Cache-Control": "no-cache", // always revalidate, so updates show up immediately
  });
  fs.createReadStream(file).pipe(res);
}

// ---------- server ----------

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const { pathname } = new URL(req.url, "http://x");

  if (!pathname.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed" });
    return serveStatic(req, res, pathname);
  }

  const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
  if (!r) {
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    return send(res, 404, { error: "Not found" });
  }
  try {
    // CSRF: browsers send Origin on cross-site POST/PUT/DELETE; it must be this site.
    if (req.method !== "GET" && !r.opts.crossOrigin) {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) fail(403, "Cross-site request blocked.");
    }
    const params = Object.fromEntries(r.keys.map((k, i) => [k, r.re.exec(pathname)[i + 1]]));
    let user = null;
    if (!r.opts.public) {
      user = currentUser(req);
      if (!user) fail(401, "Please sign in.");
      if (r.opts.admin && user.role !== "admin") fail(403, "Admins only.");
    }
    const out = await r.handler(req, res, { user, params });
    if (out !== undefined && !res.headersSent) send(res, 200, out);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : "Server error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Endpoint Vault running on http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
});
