import * as V from "./vault.js";

const PENDING_MS = 3 * 60_000; // after you click an endpoint, its tab may be filled for 3 minutes (redirects, slow logins, "Sign In" dialogs)

// ---------- pending fills (tabId -> {entryId, expires}) ----------

async function getPending() {
  const { pending } = await chrome.storage.session.get("pending");
  const now = Date.now();
  return Object.fromEntries(Object.entries(pending || {}).filter(([, p]) => p.expires > now));
}
async function setPending(tabId, value) {
  const pending = await getPending();
  if (value) pending[tabId] = value;
  else delete pending[tabId];
  await chrome.storage.session.set({ pending });
}

async function getEntry(id) {
  const entries = await V.loadEntries(); // throws LOCKED
  const entry = entries.find((e) => e.id === id);
  if (!entry) throw new Error("Endpoint not found.");
  return entry;
}

async function markUsed(id) {
  try {
    const entries = await V.loadEntries();
    const e = entries.find((x) => x.id === id);
    if (e) {
      e.lastUsed = Date.now();
      await V.saveEntries(entries);
    }
  } catch {}
}

function allowedFor(entry) {
  const hosts = [V.hostOf(entry.url), ...(entry.extraHosts || [])].filter(Boolean);
  const isIp = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":");
  const bases = [...new Set(hosts.filter((h) => !isIp(h) && h.includes(".")).map(V.baseDomain))];
  return { hosts, bases };
}

const credsOf = (entry) => ({
  name: entry.name,
  username: entry.username || "",
  password: entry.password || "",
  autoSubmit: !!entry.autoSubmit,
});

// Make sure content.js is running in the tab (pages opened before the extension was installed/reloaded don't have it).
async function ensureContentScript(tabId) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: "ping" }, { frameId: 0 });
    if (r?.pong) return;
  } catch {}
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
  } catch {
    // One broken frame (error page, sandboxed ad) makes allFrames fail – fall back to the main page.
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }
}

async function fillNow(tabId, entry) {
  await ensureContentScript(tabId);
  const { hosts, bases } = allowedFor(entry);
  // Every frame receives this; each frame fills only if its own domain is in hosts/bases.
  chrome.tabs.sendMessage(tabId, { type: "fillNow", creds: credsOf(entry), hosts, bases }).catch(() => {});
  markUsed(entry.id);
}

chrome.tabs.onRemoved.addListener((tabId) => setPending(tabId, null));

// ---------- messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  const fromPage = !!sender.tab; // content script (vs. popup / dashboard)
  const p = fromPage ? handlePage(msg, sender) : handleUi(msg);
  p.then((r) => sendResponse(r || { ok: true })).catch((e) =>
    sendResponse({ error: e.message === "LOCKED" ? "Vault is locked. Unlock it first." : e.message })
  );
  return true;
});

// From the popup / dashboard
async function handleUi(msg) {
  if (msg.type === "openAndFill") {
    const entry = await getEntry(msg.id);
    // Register the pending fill BEFORE the page starts loading, so the page can never ask too early.
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    await setPending(tab.id, { entryId: entry.id, expires: Date.now() + PENDING_MS, authTries: 0 });
    await chrome.tabs.update(tab.id, { url: entry.url });
    markUsed(entry.id);
    return { ok: true };
  }
  if (msg.type === "fillTab") {
    const entry = await getEntry(msg.id);
    const tab = await chrome.tabs.get(msg.tabId);
    if (!V.entryMatchesUrl(entry, tab.url)) throw new Error("This page's domain doesn't match the saved endpoint.");
    await fillNow(tab.id, entry);
    return { ok: true };
  }
}

// From content.js running inside web pages
async function handlePage(msg, sender) {
  const tabId = sender.tab.id;
  if (msg.type === "pendingCreds") {
    const p = (await getPending())[tabId];
    if (!p) return { none: true };
    let entry;
    try {
      entry = await getEntry(p.entryId);
    } catch {
      return { none: true };
    }
    // Only hand credentials to a frame whose own URL belongs to the saved endpoint.
    if (!V.entryMatchesUrl(entry, sender.url)) return { none: true };
    return { ...credsOf(entry), until: p.expires };
  }
  if (msg.type === "filled") {
    if (msg.pass) await setPending(tabId, null); // done; a username-only step keeps waiting for the next page
    return { ok: true };
  }
  if (msg.type === "notifyTop") {
    chrome.tabs.sendMessage(tabId, { type: "toast", text: msg.text, ok: msg.ok }, { frameId: 0 }).catch(() => {});
    return { ok: true };
  }
  return { none: true };
}

// ---------- keyboard shortcut: fill current tab ----------

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== "fill-current-tab") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) return;
  let entries;
  try {
    entries = await V.loadEntries();
  } catch {
    chrome.action.openPopup?.().catch(() => {});
    return;
  }
  const host = V.hostOf(tab.url);
  const matches = entries
    .filter((e) => V.entryMatchesUrl(e, tab.url))
    .sort((a, b) => (V.hostOf(b.url) === host) - (V.hostOf(a.url) === host) || (b.lastUsed || 0) - (a.lastUsed || 0));
  if (matches.length === 1) await fillNow(tab.id, matches[0]);
  else chrome.action.openPopup?.().catch(() => {}); // several (or none): let the user pick
});

// ---------- HTTP Basic / Digest auth (browser login pop-ups) ----------

chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    handleAuth(details).then((r) => callback(r || {}), () => callback({}));
  },
  { urls: ["<all_urls>"] },
  ["asyncBlocking"]
);

async function handleAuth(details) {
  if (details.isProxy || details.tabId < 0) return null;
  const p = (await getPending())[details.tabId];
  if (!p) return null;
  if (p.authTries >= 1) return null; // wrong credentials: fall back to the browser's own prompt
  let entry;
  try {
    entry = await getEntry(p.entryId);
  } catch {
    return null;
  }
  if (!V.entryMatchesUrl(entry, details.url)) return null;
  await setPending(details.tabId, { ...p, authTries: (p.authTries || 0) + 1 });
  return { authCredentials: { username: entry.username || "", password: entry.password || "" } };
}

// ---------- open the dashboard right after install ----------

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?full=1") });
});

// ---------- auto-lock ----------

chrome.alarms.create("autolock", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "autolock") V.isUnlocked(); // locks if the timer has expired
});
