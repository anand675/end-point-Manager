// Endpoint Vault Helper – background service worker.
// Stores no logins. When you click "Open & sign in" in the Endpoint Vault web app, it gets a
// one-time code, opens the application, and exchanges the code for that one login only when
// the opened page's domain matches the endpoint.

const PENDING_MS = 3 * 60_000;

// ---------- approved Endpoint Vault sites ----------
async function approvedApps() {
  return (await chrome.storage.local.get("approvedApps")).approvedApps || [];
}

// ---------- pending launches (memory-only storage) ----------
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
chrome.tabs.onRemoved.addListener((tabId) => setPending(tabId, null));

// ---------- domain matching ----------
const isIp = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":");
function baseDomain(host) {
  if (!host || isIp(host) || !host.includes(".")) return host;
  const parts = host.split(".");
  const two = ["co.uk", "co.in", "com.au", "co.jp", "com.br", "co.za", "com.sg", "org.uk", "gov.uk", "ac.uk", "net.au", "co.nz", "org.in", "net.in", "gov.in"];
  const lastTwo = parts.slice(-2).join(".");
  return parts.length > 2 && two.includes(lastTwo) ? parts.slice(-3).join(".") : lastTwo;
}
const hostOf = (u) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
};
function hostMatches(pageUrl, endpointUrl, extraHosts = []) {
  const page = hostOf(pageUrl);
  if (!page) return false;
  return [hostOf(endpointUrl), ...extraHosts.map((h) => h.toLowerCase())].filter(Boolean).some((h) => {
    if (h === page) return true;
    if (isIp(h) || isIp(page)) return false;
    return baseDomain(h) === baseDomain(page);
  });
}

// Exchange the one-time code for the login (once per launch; cached in memory for multi-step logins).
async function credsFor(tabId, p) {
  if (p.creds) return p.creds;
  const res = await fetch(p.apiBase + "/api/launch/redeem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: p.token }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Couldn't get the login from Endpoint Vault.");
  p.creds = data;
  p.token = null;
  await setPending(tabId, p);
  return data;
}

// ---------- messages ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.tab) return;
  handle(msg, sender).then(
    (r) => sendResponse(r || { ok: true }),
    (e) => sendResponse({ error: e.message })
  );
  return true;
});

async function handle(msg, sender) {
  const tabId = sender.tab.id;
  const senderOrigin = sender.origin || new URL(sender.url).origin;

  // --- from the Endpoint Vault web app page ---
  if (msg.type === "isApproved") return { approved: (await approvedApps()).includes(senderOrigin) };
  if (msg.type === "approve") {
    const list = await approvedApps();
    if (!list.includes(senderOrigin)) await chrome.storage.local.set({ approvedApps: [...list, senderOrigin] });
    return { ok: true };
  }
  if (msg.type === "launch") {
    if (!(await approvedApps()).includes(senderOrigin)) throw new Error("This Endpoint Vault site isn't approved in the helper.");
    let url;
    try {
      url = new URL(msg.url);
    } catch {
      throw new Error("Invalid endpoint URL.");
    }
    if (!/^https?:$/.test(url.protocol)) throw new Error("Only http/https endpoints can be opened.");
    // Register the launch before the page starts loading.
    const tab = await chrome.tabs.create({ url: "about:blank", active: true, index: sender.tab.index + 1 });
    await setPending(tab.id, { token: msg.token, apiBase: senderOrigin, url: url.href, extraHosts: (Array.isArray(msg.extraHosts) ? msg.extraHosts : []).filter((h) => typeof h === "string" && /^[a-z0-9.-]+$/i.test(h)), expires: Date.now() + PENDING_MS, authTries: 0 });
    await chrome.tabs.update(tab.id, { url: url.href });
    return { ok: true };
  }

  // --- from the opened application page ---
  if (msg.type === "pendingCreds") {
    const p = (await getPending())[tabId];
    if (!p) return { none: true };
    // Only a frame on the endpoint's own domain (or its SSO domains) gets the login.
    if (!hostMatches(sender.url, p.url, p.extraHosts)) return { none: true };
    const c = await credsFor(tabId, p);
    if (!hostMatches(sender.url, c.url, c.extraHosts)) return { none: true };
    return { name: c.name, username: c.username, password: c.password, autoSubmit: c.autoSubmit, until: p.expires };
  }
  if (msg.type === "filled") {
    if (msg.pass) await setPending(tabId, null);
    return { ok: true };
  }
  if (msg.type === "notifyTop") {
    chrome.tabs.sendMessage(tabId, { type: "toast", text: msg.text, ok: msg.ok }, { frameId: 0 }).catch(() => {});
    return { ok: true };
  }
  return { none: true };
}

// ---------- HTTP Basic / Digest auth pop-ups ----------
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
  if (!p || p.authTries >= 1 || !hostMatches(details.url, p.url, p.extraHosts)) return null;
  p.authTries = (p.authTries || 0) + 1;
  await setPending(details.tabId, p);
  const c = await credsFor(details.tabId, p);
  return { authCredentials: { username: c.username || "", password: c.password || "" } };
}
