import * as V from "./vault.js";

const $ = (id) => document.getElementById(id);
const views = ["viewSetup", "viewUnlock", "viewList", "viewEdit", "viewSettings"];

// Same page is the small toolbar popup and the full-page dashboard tab (popup.html?full=1).
const FULL = new URLSearchParams(location.search).has("full");
document.body.classList.toggle("full", FULL);
if (FULL) {
  document.title = "Endpoint Manager – Dashboard";
  $("btnFull").classList.add("hidden");
  $("btnUseTab").classList.add("hidden");
} else {
  $("searchKbd").classList.add("hidden");
}
$("version").textContent = `Endpoint Manager v${chrome.runtime.getManifest().version}`;

let entries = [];
let editingId = null;
let currentTab = null;
let activeGroup = "";

// ---------- helpers ----------

function currentView() {
  return views.find((v) => !$(v).classList.contains("hidden"));
}

function show(view) {
  views.forEach((v) => $(v).classList.toggle("hidden", v !== view));
  const unlocked = ["viewList", "viewEdit", "viewSettings"].includes(view);
  $("btnLock").classList.toggle("hidden", !unlocked);
  $("btnSettings").classList.toggle("hidden", !unlocked);
  window.scrollTo(0, 0);
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $("toast");
  t.querySelector("span").textContent = msg;
  t.querySelector("use").setAttribute("href", isError ? "#i-alert" : "#i-check");
  t.classList.toggle("error", isError);
  t.classList.remove("hidden");
  t.style.animation = "none";
  void t.offsetWidth;
  t.style.animation = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), isError ? 4000 : 2500);
}

function hash(str) {
  let h = 0;
  for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
function avatarBg(str) {
  const h = hash(str) % 360;
  return `linear-gradient(135deg, hsl(${h} 70% 52%), hsl(${(h + 35) % 360} 70% 42%))`;
}
// Environment colours: Prod = red, UAT/Staging = amber, Dev/Test = green, anything else = stable colour.
function accentFor(group) {
  if (!group) return "";
  if (/prod|live/i.test(group)) return "#e11d48";
  if (/uat|stag|pre|qa/i.test(group)) return "#d97706";
  if (/dev|test|sandbox|local/i.test(group)) return "#16a34a";
  return `hsl(${hash(group) % 360} 60% 48%)`;
}
function initials(name) {
  const words = (name || "?").replace(/[^\p{L}\p{N} ]+/gu, " ").trim().split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)) || "?";
}
function faviconUrl(pageUrl) {
  return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`);
}
function timeAgo(ts) {
  if (!ts) return "";
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
}
function svgIcon(id) {
  return `<svg><use href="#${id}"/></svg>`;
}

function strength(pw) {
  if (!pw) return { score: 0, label: "" };
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const levels = [
    [2, "Weak", "#dc2626"],
    [4, "Fair", "#d97706"],
    [5, "Good", "#65a30d"],
    [99, "Strong", "#16a34a"],
  ];
  const [, label, color] = levels.find(([max]) => score <= max);
  return { pct: Math.min(100, (score / 6) * 100), label, color };
}
function bindStrength(input, bar, text) {
  const update = () => {
    const s = strength(input.value);
    bar.style.width = (s.pct || 0) + "%";
    bar.style.background = s.color || "transparent";
    text.textContent = s.label || "";
  };
  input.addEventListener("input", update);
  return update;
}
const updateSetupStrength = bindStrength($("setupPw"), $("setupStrengthBar"), $("setupStrengthText"));
const updatePwStrength = bindStrength($("fPass"), $("pwStrengthBar"), $("pwStrengthText"));

function genPassword(len = 20) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+?";
  const rnd = crypto.getRandomValues(new Uint32Array(len));
  return Array.from(rnd, (n) => chars[n % chars.length]).join("");
}

async function copy(text, label) {
  if (!text) return toast(`No ${label.toLowerCase()} saved`, true);
  await navigator.clipboard.writeText(text);
  toast(`${label} copied`);
}

function download(filename, text, mime = "application/json") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function guard(fn) {
  try {
    await fn();
  } catch (e) {
    if (e.message === "LOCKED") return show("viewUnlock");
    toast(e.message || String(e), true);
  }
}

function busy(btn, on, text) {
  if (on) {
    btn.dataset.label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = text;
  } else if (btn.dataset.label) {
    btn.disabled = false;
    btn.innerHTML = btn.dataset.label;
  }
}

// ---------- list ----------

function renderStats() {
  const groups = new Set(entries.map((e) => e.group).filter(Boolean));
  const recent = [...entries].sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))[0];
  $("brandSub").textContent = entries.length ? `${entries.length} endpoint${entries.length === 1 ? "" : "s"} saved` : "Secure login vault";
  $("stats").innerHTML = `
    <div class="stat"><div class="stat-icon">${svgIcon("i-shield")}</div><div><div class="stat-val">${entries.length}</div><div class="stat-label">Saved endpoints</div></div></div>
    <div class="stat"><div class="stat-icon">${svgIcon("i-bolt")}</div><div><div class="stat-val">${groups.size}</div><div class="stat-label">Groups / environments</div></div></div>
    <div class="stat"><div class="stat-icon">${svgIcon("i-open")}</div><div><div class="stat-val sm" id="statRecent"></div><div class="stat-label">Last opened</div></div></div>`;
  $("statRecent").textContent = recent?.lastUsed ? `${recent.name} · ${timeAgo(recent.lastUsed)}` : "—";
}

function renderChips() {
  const counts = {};
  entries.forEach((e) => e.group && (counts[e.group] = (counts[e.group] || 0) + 1));
  const groups = Object.keys(counts).sort((a, b) => a.localeCompare(b));
  if (activeGroup && !groups.includes(activeGroup)) activeGroup = "";
  const chips = $("chips");
  chips.innerHTML = "";
  chips.classList.toggle("hidden", groups.length === 0);
  const mk = (label, value, count, color) => {
    const b = document.createElement("button");
    b.className = "chip" + (activeGroup === value ? " active" : "");
    if (color) {
      const d = document.createElement("span");
      d.className = "dot";
      d.style.background = color;
      b.appendChild(d);
    }
    b.append(label);
    const c = document.createElement("span");
    c.className = "count";
    c.textContent = count;
    b.appendChild(c);
    b.onclick = () => {
      activeGroup = value;
      renderChips();
      renderList();
    };
    chips.appendChild(b);
  };
  mk("All", "", entries.length);
  groups.forEach((g) => mk(g, g, counts[g], accentFor(g)));

  $("groupList").innerHTML = "";
  groups.forEach((g) => $("groupList").appendChild(new Option(g)));
}

function renderList() {
  const q = $("search").value.trim().toLowerCase();
  const list = $("list");
  list.innerHTML = "";

  const filtered = entries
    .filter((e) => !activeGroup || e.group === activeGroup)
    .filter((e) => !q || [e.name, e.url, e.username, e.group, e.notes].some((f) => (f || "").toLowerCase().includes(q)))
    .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name));

  $("empty").classList.toggle("hidden", entries.length > 0);
  $("noMatch").classList.toggle("hidden", !(entries.length && !filtered.length));
  document.querySelector("#viewList .toolbar").classList.toggle("hidden", entries.length === 0);

  for (const e of filtered) {
    const li = document.createElement("li");
    li.className = "item";
    li.tabIndex = 0;
    li.title = `Open ${e.url} and sign in`;
    const accent = accentFor(e.group);
    if (accent) li.style.setProperty("--accent", accent);
    li.innerHTML = `
      <div class="avatar"><span class="ini"></span><img alt="" /></div>
      <div class="info">
        <div class="name"><span class="n"></span><span class="badge hidden"></span></div>
        <div class="meta">
          <span class="user">${svgIcon("i-user")}<span class="u"></span></span>
          <span class="host">${svgIcon("i-open")}<span class="h"></span></span>
        </div>
      </div>
      <div class="actions">
        <button class="icon-btn act-hover" data-act="user" title="Copy username">${svgIcon("i-user")}</button>
        <button class="icon-btn act-hover" data-act="pass" title="Copy password">${svgIcon("i-key")}</button>
        <button class="icon-btn act-hover" data-act="edit" title="Edit">${svgIcon("i-edit")}</button>
        <button class="icon-btn open-btn" data-act="open" title="Open and sign in">${svgIcon("i-open")}</button>
      </div>`;
    const av = li.querySelector(".avatar");
    av.style.background = avatarBg(e.name || "?");
    li.querySelector(".ini").textContent = initials(e.name);
    const img = av.querySelector("img");
    img.src = faviconUrl(e.url);
    img.onerror = () => img.remove();
    li.querySelector(".n").textContent = e.name;
    if (e.group) {
      const badge = li.querySelector(".badge");
      badge.textContent = e.group;
      badge.classList.remove("hidden");
    }
    li.querySelector(".u").textContent = e.username || "no username";
    li.querySelector(".h").textContent = (V.hostOf(e.url) || e.url) + (e.lastUsed ? ` · ${timeAgo(e.lastUsed)}` : "");

    li.addEventListener("click", (ev) => {
      const act = ev.target.closest("button")?.dataset.act;
      if (act === "user") return copy(e.username, "Username");
      if (act === "pass") return copy(e.password, "Password");
      if (act === "edit") return openEdit(e.id);
      openAndFill(e.id);
    });
    li.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && ev.target === li) openAndFill(e.id);
    });
    list.appendChild(li);
  }
}

function renderMatchBar() {
  const bar = $("matchBar");
  bar.innerHTML = "";
  if (FULL || !currentTab?.url || !/^https?:/.test(currentTab.url)) return bar.classList.add("hidden");
  const matches = entries.filter((e) => V.entryMatchesUrl(e, currentTab.url));
  if (!matches.length) return bar.classList.add("hidden");

  bar.insertAdjacentHTML("beforeend", svgIcon("i-bolt"));
  const label = document.createElement("span");
  label.className = "grow";
  label.textContent = matches.length === 1 ? `Login saved for this page: ${matches[0].name}` : `${matches.length} logins saved for this page`;
  bar.appendChild(label);
  matches.slice(0, 2).forEach((m) => {
    const b = document.createElement("button");
    b.className = "btn primary";
    b.textContent = matches.length === 1 ? "Fill now" : `Fill ${m.username || m.name}`;
    b.onclick = () => fillCurrent(m.id);
    bar.appendChild(b);
  });
  bar.classList.remove("hidden");
}

async function refresh() {
  entries = await V.loadEntries();
  renderStats();
  renderChips();
  renderList();
  renderMatchBar();
}

async function openAndFill(id) {
  const res = await chrome.runtime.sendMessage({ type: "openAndFill", id });
  if (res?.error) return toast(res.error, true);
  if (FULL) {
    toast("Opening and signing in…");
    setTimeout(() => guard(refresh), 800);
  } else window.close();
}

async function fillCurrent(id) {
  const res = await chrome.runtime.sendMessage({ type: "fillTab", id, tabId: currentTab.id });
  if (res?.error) return toast(res.error, true);
  window.close();
}

// ---------- edit ----------

function openEdit(id = null) {
  editingId = id;
  const e = entries.find((x) => x.id === id) || {};
  $("editTitle").textContent = id ? `Edit ${e.name}` : "Add endpoint";
  $("fName").value = e.name || "";
  $("fGroup").value = e.group || (activeGroup || "");
  $("fUrl").value = e.url || "";
  $("fUser").value = e.username || "";
  $("fPass").value = e.password || "";
  $("fPass").type = "password";
  $("fAutoSubmit").checked = !!e.autoSubmit;
  $("fExtraHosts").value = (e.extraHosts || []).join(", ");
  $("fNotes").value = e.notes || "";
  $("btnDelete").classList.toggle("hidden", !id);
  document.querySelector("#formEdit .disclosure").open = !!(e.extraHosts || []).length;
  updatePwStrength();
  show("viewEdit");
  $("fName").focus();
}

$("formEdit").addEventListener("submit", (ev) => {
  ev.preventDefault();
  guard(async () => {
    const url = V.normalizeUrl($("fUrl").value);
    try {
      new URL(url);
    } catch {
      throw new Error("That endpoint URL doesn't look valid.");
    }
    const data = {
      name: $("fName").value.trim(),
      group: $("fGroup").value.trim(),
      url,
      username: $("fUser").value.trim(),
      password: $("fPass").value,
      autoSubmit: $("fAutoSubmit").checked,
      extraHosts: $("fExtraHosts").value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
      notes: $("fNotes").value,
      updatedAt: Date.now(),
    };
    const current = await V.loadEntries();
    if (editingId) {
      const i = current.findIndex((x) => x.id === editingId);
      current[i] = { ...current[i], ...data };
    } else {
      current.push({ id: crypto.randomUUID(), createdAt: Date.now(), ...data });
    }
    await V.saveEntries(current);
    toast(editingId ? "Changes saved" : "Endpoint added");
    await refresh();
    show("viewList");
  });
});

$("btnDelete").onclick = () =>
  guard(async () => {
    const e = entries.find((x) => x.id === editingId);
    if (!confirm(`Delete "${e?.name}"?\n\nThis can't be undone.`)) return;
    await V.saveEntries((await V.loadEntries()).filter((x) => x.id !== editingId));
    toast("Endpoint deleted");
    await refresh();
    show("viewList");
  });

$("btnCancel").onclick = $("btnEditBack").onclick = () => show("viewList");
$("btnShowPw").onclick = () => {
  const p = $("fPass");
  p.type = p.type === "password" ? "text" : "password";
  $("btnShowPw").querySelector("use").setAttribute("href", "#i-eye");
};
$("btnGenPw").onclick = () => {
  $("fPass").value = genPassword();
  $("fPass").type = "text";
  updatePwStrength();
};
$("btnUseTab").onclick = () => {
  if (!currentTab?.url) return;
  $("fUrl").value = currentTab.url;
  if (!$("fName").value) $("fName").value = currentTab.title || V.hostOf(currentTab.url);
};

// ---------- list toolbar ----------

$("search").addEventListener("input", renderList);
$("btnAdd").onclick = $("btnAddEmpty").onclick = () => openEdit();
$("search").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") $("list").querySelector(".item")?.click();
  if (ev.key === "ArrowDown") $("list").querySelector(".item")?.focus();
});

// Keyboard: "/" search, "n" new, Esc back
document.addEventListener("keydown", (ev) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  const view = currentView();
  if (ev.key === "Escape" && (view === "viewEdit" || view === "viewSettings")) return show("viewList");
  if (typing || view !== "viewList") return;
  if (ev.key === "/") {
    ev.preventDefault();
    $("search").focus();
  } else if (ev.key.toLowerCase() === "n" && !ev.ctrlKey && !ev.metaKey) {
    ev.preventDefault();
    openEdit();
  }
});

// ---------- setup / unlock / lock ----------

$("formSetup").addEventListener("submit", (ev) => {
  ev.preventDefault();
  guard(async () => {
    if ($("setupPw").value !== $("setupPw2").value) throw new Error("Passwords don't match.");
    const btn = ev.target.querySelector('[type="submit"]');
    busy(btn, true, "Creating vault…");
    try {
      await V.createVault($("setupPw").value);
    } finally {
      busy(btn, false);
    }
    ev.target.reset();
    updateSetupStrength();
    await refresh();
    show("viewList");
    toast("Vault created");
  });
});

$("btnSetupImport").onclick = () =>
  guard(async () => {
    const file = $("setupImportFile").files[0];
    if (!file) throw new Error("Choose a backup file first.");
    await V.importVault(JSON.parse(await file.text()), $("setupImportPw").value);
    await refresh();
    show("viewList");
    toast("Backup restored");
  });

$("formUnlock").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const btn = $("btnUnlock");
  busy(btn, true, "Unlocking…");
  V.unlock($("unlockPw").value)
    .then(async () => {
      $("unlockPw").value = "";
      await refresh();
      show("viewList");
      $("search").focus();
    })
    .catch((e) => {
      toast(e.message, true);
      const card = document.querySelector("#viewUnlock .auth-card");
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
      $("unlockPw").select();
    })
    .finally(() => busy(btn, false));
});

$("btnLock").onclick = async () => {
  await V.lock();
  entries = [];
  $("brandSub").textContent = "Secure login vault";
  show("viewUnlock");
  $("unlockPw").focus();
};

// ---------- settings ----------

async function renderBackupInfo() {
  const { lastBackupAt } = await chrome.storage.local.get("lastBackupAt");
  const el = $("lastBackup");
  el.textContent = lastBackupAt ? `Last backup: ${new Date(lastBackupAt).toLocaleString()}` : "⚠ You haven't exported a backup yet.";
  el.style.color = lastBackupAt ? "" : "var(--warn)";
}

$("btnSettings").onclick = async () => {
  $("sAutoLock").value = await V.getAutoLockMinutes();
  await renderBackupInfo();
  show("viewSettings");
};
$("btnBack").onclick = () => show("viewList");

$("btnFull").onclick = async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?full=1") });
  window.close();
};

// Dashboard tab: pick up changes made in the popup or other tabs, and notice auto-lock.
if (FULL) {
  window.addEventListener("focus", async () => {
    if (currentView() === "viewEdit") return; // don't disturb an open form
    if (!(await V.vaultExists())) return show("viewSetup");
    if (!(await V.isUnlocked())) return show("viewUnlock");
    if (currentView() === "viewList") await guard(refresh);
  });
}

$("btnSaveSettings").onclick = () =>
  guard(async () => {
    const m = Math.max(0, Math.min(1440, parseInt($("sAutoLock").value, 10) || 0));
    $("sAutoLock").value = m;
    await V.setAutoLockMinutes(m);
    toast("Settings saved");
  });

$("btnExport").onclick = () =>
  guard(async () => {
    const blob = await V.exportVault();
    download(`endpoint-manager-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(blob, null, 2));
    await chrome.storage.local.set({ lastBackupAt: Date.now() });
    await renderBackupInfo();
    toast("Encrypted backup downloaded");
  });

$("btnExportCsv").onclick = () =>
  guard(async () => {
    if (!confirm("The CSV file will contain ALL passwords in plain text.\nDelete it after use.\n\nContinue?")) return;
    const rows = [["name", "group", "url", "username", "password", "notes"]];
    (await V.loadEntries()).forEach((e) => rows.push([e.name, e.group, e.url, e.username, e.password, e.notes]));
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    download("endpoint-manager-export.csv", csv, "text/csv");
  });

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQ = false;
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim()));
}

$("importCsv").addEventListener("change", () =>
  guard(async () => {
    const file = $("importCsv").files[0];
    if (!file) return;
    const rows = parseCsv((await file.text()).replace(/^﻿/, ""));
    const header = rows.shift().map((h) => h.trim().toLowerCase());
    const col = (names) => header.findIndex((h) => names.includes(h));
    const idx = {
      name: col(["name", "title"]),
      group: col(["group", "folder", "environment"]),
      url: col(["url", "endpoint", "login_uri", "website"]),
      username: col(["username", "user", "login", "login_username"]),
      password: col(["password", "login_password"]),
      notes: col(["notes", "note", "extra"]),
    };
    if (idx.url < 0) throw new Error("The CSV needs a 'url' column.");
    const current = await V.loadEntries();
    let added = 0;
    for (const r of rows) {
      const get = (k) => (idx[k] >= 0 ? (r[idx[k]] || "").trim() : "");
      const url = V.normalizeUrl(get("url"));
      if (!url) continue;
      current.push({
        id: crypto.randomUUID(),
        name: get("name") || V.hostOf(url),
        group: get("group"),
        url,
        username: get("username"),
        password: idx.password >= 0 ? r[idx.password] || "" : "",
        notes: get("notes"),
        autoSubmit: false,
        extraHosts: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      added++;
    }
    await V.saveEntries(current);
    $("importCsv").value = "";
    await refresh();
    toast(`Imported ${added} endpoint${added === 1 ? "" : "s"}`);
  })
);

$("formChangePw").addEventListener("submit", (ev) => {
  ev.preventDefault();
  guard(async () => {
    if ($("cpNew").value !== $("cpNew2").value) throw new Error("New passwords don't match.");
    await V.changeMasterPassword($("cpOld").value, $("cpNew").value);
    ev.target.reset();
    toast("Master password changed. Export a new backup.");
  });
});

// ---------- init ----------

(async () => {
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!(await V.vaultExists())) {
    show("viewSetup");
    $("setupPw").focus();
    return;
  }
  if (!(await V.isUnlocked())) {
    show("viewUnlock");
    $("unlockPw").focus();
    return;
  }
  await V.touch();
  await guard(refresh);
  show("viewList");
  $("search").focus();
})();
