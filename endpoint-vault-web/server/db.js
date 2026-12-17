// SQLite database (built into Node 22.13+, no npm packages) + encryption helpers.
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DATA_DIR = path.resolve(process.env.DATA_DIR || "./data");
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "vault.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('admin','developer','tester')),
    pass_hash     TEXT NOT NULL,
    active        INTEGER NOT NULL DEFAULT 1,
    must_change   INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    last_login    INTEGER
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS endpoints (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    grp          TEXT NOT NULL DEFAULT '',
    url          TEXT NOT NULL,
    username     TEXT NOT NULL DEFAULT '',
    password_enc TEXT NOT NULL DEFAULT '',
    auto_submit  INTEGER NOT NULL DEFAULT 0,
    extra_hosts  TEXT NOT NULL DEFAULT '',
    notes        TEXT NOT NULL DEFAULT '',
    owner_id     INTEGER NOT NULL REFERENCES users(id),
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  -- Who may use an endpoint: a single user, or everyone with a role.
  -- level 'use'  = open & autofill only (password hidden in the UI)
  -- level 'view' = may also reveal / copy the password
  CREATE TABLE IF NOT EXISTS access (
    endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
    subject     TEXT NOT NULL,              -- 'user:<id>' or 'role:<role>'
    level       TEXT NOT NULL CHECK (level IN ('use','view')),
    PRIMARY KEY (endpoint_id, subject)
  );

  CREATE TABLE IF NOT EXISTS launch_tokens (
    token_hash  TEXT PRIMARY KEY,
    endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires     INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    at        INTEGER NOT NULL,
    user_id   INTEGER,
    username  TEXT,
    action    TEXT NOT NULL,
    target    TEXT NOT NULL DEFAULT '',
    ip        TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS audit_at ON audit(at DESC);
`);

// ---------- encryption at rest (AES-256-GCM) ----------
// Key from VAULT_KEY (64 hex chars) or generated once into DATA_DIR/vault.key.
function loadKey() {
  if (process.env.VAULT_KEY) {
    const k = Buffer.from(process.env.VAULT_KEY, "hex");
    if (k.length !== 32) throw new Error("VAULT_KEY must be 64 hex characters (32 bytes).");
    return k;
  }
  const file = path.join(DATA_DIR, "vault.key");
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
    console.log(`Generated a new encryption key: ${file}  <-- BACK THIS FILE UP (without it saved passwords can't be decrypted).`);
  }
  return Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex");
}
const KEY = loadKey();

export function encrypt(text) {
  if (!text) return "";
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const data = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

export function decrypt(blob) {
  if (!blob) return "";
  const [, iv, tag, data] = blob.split(".");
  const d = crypto.createDecipheriv("aes-256-gcm", KEY, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

// ---------- app login passwords (scrypt) ----------

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${h.toString("hex")}`;
}

export function verifyPassword(pw, stored) {
  const [, salt, hash] = (stored || "scrypt$00$00").split("$");
  const h = crypto.scryptSync(String(pw), Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hash, "hex");
  return expected.length === h.length && crypto.timingSafeEqual(h, expected);
}

export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const randomToken = () => crypto.randomBytes(32).toString("base64url");
