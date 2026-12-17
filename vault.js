// Encrypted vault shared by the popup and the background service worker.
// Entries are encrypted with AES-GCM-256; the key is derived from your master
// password with PBKDF2-SHA256. Only ciphertext is written to disk
// (chrome.storage.local). While unlocked, the derived key lives in
// chrome.storage.session, which is memory-only and cleared when the browser closes.

const PBKDF2_ITERATIONS = 310000;
export const DEFAULT_AUTOLOCK_MIN = 15;

const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

async function encryptJson(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), data: b64(ct) };
}

async function decryptJson(key, { iv, data }) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(data));
  return JSON.parse(dec.decode(pt));
}

async function getStoredVault() {
  const { vault } = await chrome.storage.local.get("vault");
  return vault || null;
}

export async function vaultExists() {
  return !!(await getStoredVault());
}

async function getSessionKey() {
  const { vaultKey, unlockedUntil } = await chrome.storage.session.get(["vaultKey", "unlockedUntil"]);
  if (!vaultKey) return null;
  if (unlockedUntil && Date.now() > unlockedUntil) {
    await lock();
    return null;
  }
  return crypto.subtle.importKey("raw", unb64(vaultKey), "AES-GCM", true, ["encrypt", "decrypt"]);
}

async function storeSessionKey(key) {
  const raw = await crypto.subtle.exportKey("raw", key);
  const minutes = await getAutoLockMinutes();
  await chrome.storage.session.set({
    vaultKey: b64(raw),
    unlockedUntil: minutes > 0 ? Date.now() + minutes * 60000 : 0,
  });
}

export async function touch() {
  // Extend the auto-lock timer on activity.
  const { vaultKey } = await chrome.storage.session.get("vaultKey");
  if (!vaultKey) return;
  const minutes = await getAutoLockMinutes();
  await chrome.storage.session.set({ unlockedUntil: minutes > 0 ? Date.now() + minutes * 60000 : 0 });
}

export async function getAutoLockMinutes() {
  const { autoLockMin } = await chrome.storage.local.get("autoLockMin");
  return typeof autoLockMin === "number" ? autoLockMin : DEFAULT_AUTOLOCK_MIN;
}

export async function setAutoLockMinutes(min) {
  await chrome.storage.local.set({ autoLockMin: min });
  await touch();
}

export async function isUnlocked() {
  return !!(await getSessionKey());
}

export async function createVault(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt);
  const payload = await encryptJson(key, { entries: [] });
  await chrome.storage.local.set({ vault: { v: 1, salt: b64(salt), iter: PBKDF2_ITERATIONS, ...payload } });
  await storeSessionKey(key);
}

export async function unlock(password) {
  const vault = await getStoredVault();
  if (!vault) throw new Error("No vault exists yet.");
  const key = await deriveKey(password, unb64(vault.salt));
  try {
    await decryptJson(key, vault);
  } catch {
    throw new Error("Wrong master password.");
  }
  await storeSessionKey(key);
}

export async function lock() {
  await chrome.storage.session.remove(["vaultKey", "unlockedUntil"]);
}

// Decrypted vault contents: { entries: [...], deleted: { id: timestamp } }.
// "deleted" keeps ids of removed entries (harmless; kept for backup compatibility).
async function loadPayload(key) {
  const p = await decryptJson(key, await getStoredVault());
  return { entries: p.entries || [], deleted: p.deleted || {} };
}

async function writePayload(key, payload) {
  const vault = await getStoredVault();
  await chrome.storage.local.set({ vault: { ...vault, ...(await encryptJson(key, payload)) } });
}

export async function loadEntries() {
  const key = await getSessionKey();
  if (!key) throw new Error("LOCKED");
  return (await loadPayload(key)).entries;
}

export async function saveEntries(entries) {
  const key = await getSessionKey();
  if (!key) throw new Error("LOCKED");
  const old = await loadPayload(key);
  const keep = new Set(entries.map((e) => e.id));
  const deleted = { ...old.deleted };
  for (const e of old.entries) if (!keep.has(e.id)) deleted[e.id] = Date.now();
  await writePayload(key, { entries, deleted });
  await touch();
}

export async function changeMasterPassword(oldPassword, newPassword) {
  await unlock(oldPassword); // verifies old password
  const payload = await loadPayload(await getSessionKey());
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(newPassword, salt);
  await chrome.storage.local.set({ vault: { v: 1, salt: b64(salt), iter: PBKDF2_ITERATIONS, ...(await encryptJson(key, payload)) } });
  await storeSessionKey(key);
}

// Encrypted backup: the vault blob as-is (still needs the master password to open).
export async function exportVault() {
  return getStoredVault();
}

export async function importVault(blob, password) {
  if (!blob || !blob.salt || !blob.iv || !blob.data) throw new Error("Not a valid backup file.");
  const key = await deriveKey(password, unb64(blob.salt));
  try {
    await decryptJson(key, blob);
  } catch {
    throw new Error("That password does not open this backup.");
  }
  await chrome.storage.local.set({ vault: blob });
  await storeSessionKey(key);
}

// ---------- URL matching ----------

export function normalizeUrl(url) {
  url = (url || "").trim();
  if (!url) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "https://" + url;
  return url;
}

export function hostOf(url) {
  try {
    return new URL(normalizeUrl(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isIp(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

// "app.prod.example.com" -> "example.com" (simple heuristic, good enough for matching)
export function baseDomain(host) {
  if (!host || isIp(host) || !host.includes(".")) return host;
  const parts = host.split(".");
  const twoLevelTlds = ["co.uk", "co.in", "com.au", "co.jp", "com.br", "co.za", "com.sg", "org.uk", "gov.uk", "ac.uk", "net.au", "co.nz"];
  const lastTwo = parts.slice(-2).join(".");
  if (parts.length > 2 && twoLevelTlds.includes(lastTwo)) return parts.slice(-3).join(".");
  return lastTwo;
}

// Is it safe to put this entry's credentials into a page at pageUrl?
export function entryMatchesUrl(entry, pageUrl) {
  const pageHost = hostOf(pageUrl);
  if (!pageHost) return false;
  const allowed = [hostOf(entry.url), ...(entry.extraHosts || []).map((h) => h.trim().toLowerCase())].filter(Boolean);
  return allowed.some((h) => {
    if (h === pageHost) return true;
    if (isIp(h) || isIp(pageHost)) return false;
    return baseDomain(h) === baseDomain(pageHost);
  });
}
