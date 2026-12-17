// Endpoint Vault – single-page web app (no framework, no build step).

// ---------------- tiny DOM helpers ----------------
const $ = (sel, root = document) => root.querySelector(sel);
const icon = (id, cls = "") => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (cls) s.setAttribute("class", cls);
  const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
  u.setAttribute("href", "#" + id);
  s.appendChild(u);
  return s;
};
// el("div.card#id", {attrs/props/on*}, ...children)  (text children are escaped)
function el(spec, props = {}, ...kids) {
  const [, tag = "div", id, cls] = /^([a-z0-9]+)?(?:#([\w-]+))?((?:\.[\w-]+)*)$/i.exec(spec) || [];
  const n = document.createElement(tag || "div");
  if (id) n.id = id;
  if (cls) n.className = cls.slice(1).replace(/\./g, " ");
  if (props == null || typeof props !== "object" || props instanceof Node || Array.isArray(props)) {
    kids.unshift(props);
    props = {};
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "style") Object.entries(v).forEach(([p, val]) => n.style.setProperty(p, val));
    else if (k === "class") n.className += " " + v;
    else if (k in n && !["list", "form"].includes(k)) n[k] = v;
    else n.setAttribute(k, v === true ? "" : v); // attribute-only (e.g. form="id", list="id", data-*)
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}

// ---------------- state ----------------
const state = { me: null, endpoints: [], users: [], helper: null, group: "", owner: "", query: "" };
const ROLE_LABEL = { admin: "Admin", developer: "Developer", tester: "Tester" };
const ROLE_COLOR = { admin: "#7c3aed", developer: "#2563eb", tester: "#0d9488" };
const isAdmin = () => state.me?.role === "admin";

// ---------------- api ----------------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith("/api/login") && !url.startsWith("/api/me/password")) {
    state.me = null;
    renderLogin();
    throw new Error(data.error || "Please sign in.");
  }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

// ---------------- ui helpers ----------------
let toastTimer;
function toast(msg, isError = false) {
  const t = $("#toast");
  t.querySelector("span").textContent = msg;
  t.querySelector("use").setAttribute("href", isError ? "#i-alert" : "#i-check");
  t.classList.toggle("error", isError);
  t.classList.remove("hidden");
  t.style.animation = "none";
  void t.offsetWidth;
  t.style.animation = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), isError ? 4500 : 2600);
}
async function guard(fn, btn) {
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } catch (e) {
    toast(e.message || String(e), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);
const avatarBg = (s) => {
  const h = hash(s) % 360;
  return `linear-gradient(135deg, hsl(${h} 70% 52%), hsl(${(h + 35) % 360} 70% 42%))`;
};
function accentFor(group) {
  if (!group) return "";
  if (/prod|live/i.test(group)) return "#e11d48";
  if (/uat|stag|pre|qa/i.test(group)) return "#d97706";
  if (/dev|test|sandbox|local/i.test(group)) return "#16a34a";
  return `hsl(${hash(group) % 360} 60% 48%)`;
}
function initials(name) {
  const w = String(name || "?").replace(/[^\p{L}\p{N} ]+/gu, " ").trim().split(/\s+/);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || "?").slice(0, 2)) || "?";
}
const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};
function timeAgo(ts) {
  if (!ts) return "";
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
}
const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString() : "—");
function genPassword(len = 18) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+?";
  return Array.from(crypto.getRandomValues(new Uint32Array(len)), (n) => chars[n % chars.length]).join("");
}
function strength(pw) {
  if (!pw) return { pct: 0, label: "", color: "transparent" };
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (pw.length >= 16) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  const [label, color] = s <= 2 ? ["Weak", "#dc2626"] : s <= 4 ? ["Fair", "#d97706"] : s <= 5 ? ["Good", "#65a30d"] : ["Strong", "#16a34a"];
  return { pct: (s / 6) * 100, label, color };
}
function strengthMeter(input) {
  const bar = el("i"), text = el("span.muted");
  const update = () => {
    const s = strength(input.value);
    bar.style.width = s.pct + "%";
    bar.style.background = s.color;
    text.textContent = s.label;
  };
  input.addEventListener("input", update);
  update();
  return Object.assign(el("div.strength", el("div.strength-bar", bar), text), { update });
}
async function copyText(text, label) {
  await navigator.clipboard.writeText(text || "");
  toast(`${label} copied`);
}
const field = (label, input, hint) => el("label.field", el("span", label), input, hint ? el("small", hint) : null);
const roleBadge = (role) => el("span.role-pill", { style: { "--accent": ROLE_COLOR[role] } }, ROLE_LABEL[role] || role);
function passwordInput(id, opts = {}) {
  const input = el("input", { id, type: "password", autocomplete: "new-password", ...opts });
  const show = el("button.ig-btn", { type: "button", title: "Show / hide", onclick: () => (input.type = input.type === "password" ? "text" : "password") }, icon("i-eye"));
  const gen = el("button.ig-btn", { type: "button", title: "Generate strong password", onclick: () => { input.value = genPassword(); input.type = "text"; input.dispatchEvent(new Event("input")); } }, icon("i-dice"));
  return { input, group: el("div.input-group", input, show, gen) };
}

// ---------------- modal ----------------
function modal(title, body, foot, { small = false } = {}) {
  const close = () => {
    backdrop.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e) => e.key === "Escape" && close();
  const backdrop = el(
    "div.modal-backdrop",
    { onmousedown: (e) => e.target === backdrop && close() },
    el(`div.modal${small ? ".sm" : ""}`, { role: "dialog", "aria-modal": "true" },
      el("div.modal-head", el("h2", title), el("button.icon-btn", { type: "button", title: "Close", onclick: close }, icon("i-x"))),
      el("div.modal-body", body),
      foot ? el("div.modal-foot", foot) : null
    )
  );
  document.addEventListener("keydown", onKey);
  $("#modalRoot").appendChild(backdrop);
  setTimeout(() => backdrop.querySelector("input:not([type=hidden]), select, textarea")?.focus(), 50);
  return { close, root: backdrop };
}
function confirmBox(title, message, okLabel = "Confirm", danger = true) {
  return new Promise((resolve) => {
    let m;
    const ok = el(`button.btn${danger ? ".danger" : ".primary"}`, { onclick: () => (m.close(), resolve(true)) }, okLabel);
    m = modal(title, el("p", { style: { margin: "0 0 14px" } }, message), [el("span.spacer"), el("button.btn", { onclick: () => (m.close(), resolve(false)) }, "Cancel"), ok], { small: true });
    ok.focus();
  });
}

// ---------------- autofill helper bridge ----------------
function detectHelper() {
  const v = document.documentElement.getAttribute("data-ev-helper");
  if (v) state.helper = v;
}
window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== "ev-helper") return;
  if (e.data.type === "ready") {
    state.helper = e.data.version || "1";
    renderHelperStatus();
  }
  if (e.data.type === "error") toast(e.data.message, true);
});

async function launch(ep) {
  detectHelper();
  // Without the helper, open the tab right away (inside the click) so pop-up blockers allow it.
  const win = state.helper ? null : window.open("about:blank", "_blank");
  try {
    const r = await api("POST", `/api/endpoints/${ep.id}/launch`);
    if (state.helper) {
      window.postMessage({ source: "ev-app", type: "launch", token: r.token, url: r.url, extraHosts: r.extraHosts }, location.origin);
      toast(`Opening ${ep.name} and signing in…`);
    } else {
      if (win) {
        win.opener = null;
        win.location.href = r.url;
      } else window.open(r.url, "_blank", "noopener");
      noHelperDialog(ep);
    }
    ep.lastUsed = Date.now();
  } catch (e) {
    win?.close();
    toast(e.message, true);
  }
}

function noHelperDialog(ep) {
  let m;
  const body = el("div",
    el("div.callout.warn", icon("i-alert"), el("span", "The autofill helper isn't installed in this browser, so the login wasn't filled automatically. Install it once (2 minutes) to sign in with one click.")),
    ep.canReveal
      ? el("div.btn-row", { style: { display: "flex", gap: "8px", "flex-wrap": "wrap", "margin-bottom": "12px" } },
          el("button.btn", { onclick: () => copyText(ep.username, "Username") }, icon("i-user"), "Copy username"),
          el("button.btn", { onclick: () => guard(async () => copyText((await api("POST", `/api/endpoints/${ep.id}/reveal`)).password, "Password")) }, icon("i-key"), "Copy password"))
      : el("p.muted", "You have “use only” access, so the password can't be shown. Install the helper to sign in.")
  );
  m = modal("Sign in to " + ep.name, body, [el("a.btn", { href: "#/account", onclick: () => m.close() }, icon("i-download"), "How to install the helper"), el("span.spacer"), el("button.btn.primary", { onclick: () => m.close() }, "OK")], { small: true });
}

// ---------------- auth screens ----------------
function authScreen(title, subtitle, iconId, form) {
  const app = $("#app");
  app.replaceChildren(el("div.auth", el("div.auth-card", el("div.auth-icon", icon(iconId)), el("h1", title), el("p", subtitle), form)));
  setTimeout(() => app.querySelector("input")?.focus(), 30);
}

function renderSetup() {
  const pw = passwordInput("sp", { required: true, minLength: 8 });
  const meter = strengthMeter(pw.input);
  const form = el("form",
    { onsubmit: (e) => {
        e.preventDefault();
        const f = e.target;
        if (pw.input.value !== f.sp2.value) return toast("Passwords don't match", true);
        guard(async () => {
          const r = await api("POST", "/api/setup", { name: f.name_.value, username: f.username.value, password: pw.input.value });
          state.me = r.user;
          toast("Admin account created");
          start();
        }, f.querySelector("button[type=submit]"));
      } },
    el("div.callout.info", icon("i-shield"), el("span", "First-time setup: create the administrator account.")),
    field("Your name", el("input", { name: "name_", required: true, placeholder: "e.g. Ravi Kumar" })),
    field("Admin username", el("input", { name: "username", required: true, autocomplete: "username", placeholder: "admin" })),
    el("label.field", el("span", "Password"), pw.group, meter),
    field("Confirm password", el("input", { name: "sp2", type: "password", required: true, minLength: 8 })),
    el("button.btn.primary.block", { type: "submit" }, "Create admin account")
  );
  authScreen("Welcome to Endpoint Vault", "Manage application logins for your team, with role-based access.", "i-shield", form);
}

function renderLogin() {
  $("#modalRoot").replaceChildren();
  const form = el("form",
    { onsubmit: (e) => {
        e.preventDefault();
        const f = e.target;
        guard(async () => {
          try {
            const r = await api("POST", "/api/login", { username: f.username.value, password: f.password.value });
            state.me = r.user;
            start();
          } catch (err) {
            const card = $(".auth-card");
            card.classList.remove("shake");
            void card.offsetWidth;
            card.classList.add("shake");
            f.password.select();
            throw err;
          }
        }, f.querySelector("button[type=submit]"));
      } },
    field("Username", el("input", { name: "username", required: true, autocomplete: "username" })),
    field("Password", el("input", { name: "password", type: "password", required: true, autocomplete: "current-password" })),
    el("button.btn.primary.block", { type: "submit" }, "Sign in")
  );
  authScreen("Sign in", "Endpoint Vault · secure team logins", "i-lock", form);
}

function renderForceChange() {
  const pw = passwordInput("np", { required: true, minLength: 8 });
  const form = el("form",
    { onsubmit: (e) => {
        e.preventDefault();
        const f = e.target;
        if (pw.input.value !== f.np2.value) return toast("Passwords don't match", true);
        guard(async () => {
          await api("POST", "/api/me/password", { currentPassword: f.cur.value, newPassword: pw.input.value });
          state.me.mustChange = false;
          toast("Password updated");
          start();
        }, f.querySelector("button[type=submit]"));
      } },
    el("div.callout.warn", icon("i-alert"), el("span", "Your admin gave you a temporary password. Choose your own password to continue.")),
    field("Temporary password", el("input", { name: "cur", type: "password", required: true, autocomplete: "current-password" })),
    el("label.field", el("span", "New password"), pw.group, strengthMeter(pw.input)),
    field("Confirm new password", el("input", { name: "np2", type: "password", required: true, minLength: 8 })),
    el("button.btn.primary.block", { type: "submit" }, "Save and continue"),
    el("button.btn.block", { type: "button", style: { "margin-top": "8px" }, onclick: logout }, "Sign out")
  );
  authScreen("Set your password", `Signed in as ${state.me.username}`, "i-key", form);
}

async function logout() {
  await api("POST", "/api/logout").catch(() => {});
  state.me = null;
  renderLogin();
}

// ---------------- shell ----------------
function navLink(hash, iconId, label, count) {
  const active = (location.hash || "#/endpoints").startsWith(hash);
  return el("a" + (active ? ".active" : ""), { href: hash }, icon(iconId), label, count != null ? el("span.count", count) : null);
}

function renderHelperStatus() {
  const box = $("#helperStatus");
  if (!box) return;
  detectHelper();
  box.className = "helper-status" + (state.helper ? " on" : "");
  box.replaceChildren(el("span.dot"), state.helper ? "Autofill helper connected" : "Autofill helper not installed", state.helper ? null : el("a", { href: "#/account" }, "Install"));
}

function renderShell(title, content) {
  const shell = el("div.shell",
    el("aside.sidebar",
      el("div.brand", el("div.logo", icon("i-shield")), el("div", el("div.brand-name", "Endpoint Vault"), el("div.brand-sub", "Team login manager"))),
      el("nav.nav",
        navLink("#/endpoints", "i-grid", "Endpoints", state.endpoints.length || null),
        isAdmin() ? [el("div.nav-label", "Administration"), navLink("#/users", "i-users", "Users & roles", state.users.length || null), navLink("#/audit", "i-list", "Audit log")] : null,
        el("div.nav-label", "Account"),
        navLink("#/account", "i-user", "My account")
      ),
      el("div.sidebar-foot",
        el("div.me",
          el("div.avatar", { style: { width: "36px", height: "36px", "border-radius": "50%", "font-size": "12px", background: avatarBg(state.me.username) } }, initials(state.me.name)),
          el("div.who", el("b", state.me.name), roleBadge(state.me.role)),
          el("button.icon-btn", { title: "Sign out", onclick: logout }, icon("i-logout"))
        ),
        el("div#helperStatus.helper-status")
      )
    ),
    el("main.main",
      el("div.mobile-top", el("button.icon-btn", { onclick: () => shell.classList.toggle("nav-open") }, icon("i-menu")), el("b", title)),
      content
    )
  );
  shell.querySelector(".sidebar").addEventListener("click", (e) => e.target.closest("a") && shell.classList.remove("nav-open"));
  $("#app").replaceChildren(shell);
  renderHelperStatus();
}

// ---------------- endpoints page ----------------
async function loadEndpoints() {
  state.endpoints = (await api("GET", "/api/endpoints")).endpoints;
}
async function loadUsers() {
  if (isAdmin()) state.users = (await api("GET", "/api/users")).users;
}

function accessSummary(ep) {
  if (!ep.access?.length) return el("span.tag", "Private");
  const roles = ep.access.filter((a) => a.subject.startsWith("role:")).map((a) => (a.subject === "role:developer" ? "All developers" : "All testers"));
  const users = ep.access.filter((a) => a.subject.startsWith("user:")).length;
  return el("span.tag", "Shared: " + [...roles, users ? `${users} user${users > 1 ? "s" : ""}` : null].filter(Boolean).join(", "));
}

function endpointCard(ep) {
  const accent = accentFor(ep.group);
  const mine = ep.owner?.id === state.me.id;
  const levelTag =
    ep.level === "use" ? el("span.tag.lvl-use", "Use only")
    : ep.level === "view" ? el("span.tag.lvl-view", "Can view password")
    : ep.level === "owner" ? el("span.tag", "Added by you")
    : null;
  const card = el("li.card-ep", { tabIndex: 0, title: `Open ${ep.url} and sign in`, style: accent ? { "--accent": accent } : {} },
    el("div.card-top",
      el("div.avatar", { style: { background: avatarBg(ep.name) } }, initials(ep.name)),
      el("div.info",
        el("div.ep-name", el("span.n", ep.name), ep.group ? el("span.badge", ep.group) : null),
        el("div.meta",
          el("span", icon("i-user"), el("span", ep.username || "no username")),
          el("span", icon("i-open"), el("span", hostOf(ep.url) + (ep.lastUsed ? ` · ${timeAgo(ep.lastUsed)}` : "")))
        )
      )
    ),
    el("div.tags",
      levelTag,
      isAdmin() ? accessSummary(ep) : null,
      isAdmin() && !mine && ep.owner ? el("span.tag", `Added by ${ep.owner.name}`) : null,
      !ep.hasPassword ? el("span.tag.lvl-use", "No password saved") : null
    ),
    el("div.card-actions",
      el("button.icon-btn", { title: "Copy username", "data-act": "user" }, icon("i-user")),
      ep.canReveal ? el("button.icon-btn", { title: "Show password", "data-act": "reveal" }, icon("i-key")) : null,
      ep.canEdit ? el("button.icon-btn", { title: isAdmin() ? "Edit & manage access" : "Edit", "data-act": "edit" }, icon("i-edit")) : null,
      el("button.btn.primary.sm.open", { "data-act": "open" }, icon("i-open"), "Open & sign in")
    )
  );
  card.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "user") return copyText(ep.username, "Username");
    if (act === "reveal") return revealDialog(ep);
    if (act === "edit") return endpointDialog(ep);
    launch(ep);
  });
  card.addEventListener("keydown", (e) => e.key === "Enter" && e.target === card && launch(ep));
  return card;
}

function renderEndpoints() {
  const eps = state.endpoints;
  const groups = {};
  eps.forEach((e) => e.group && (groups[e.group] = (groups[e.group] || 0) + 1));
  if (state.group && !groups[state.group]) state.group = "";

  const recent = [...eps].filter((e) => e.lastUsed).sort((a, b) => b.lastUsed - a.lastUsed)[0];
  const stat = (iconId, val, label, sm) => el("div.stat", el("div.stat-icon", icon(iconId)), el("div", el("div" + (sm ? ".stat-val.sm" : ".stat-val"), val), el("div.stat-label", label)));
  const stats = isAdmin()
    ? el("div.stats",
        stat("i-grid", eps.length, "Endpoints"),
        stat("i-users", state.users.filter((u) => u.active).length, "Active users"),
        stat("i-bolt", eps.filter((e) => e.access?.length).length, "Shared with team"),
        stat("i-user", eps.filter((e) => e.owner?.id !== state.me.id).length, "Added by team members"))
    : el("div.stats",
        stat("i-grid", eps.length, "Endpoints you can use"),
        stat("i-user", eps.filter((e) => e.level === "owner").length, "Added by you"),
        stat("i-bolt", Object.keys(groups).length, "Groups / environments"),
        stat("i-open", recent ? `${recent.name} · ${timeAgo(recent.lastUsed)}` : "—", "Last opened", true));

  const search = el("input", { type: "search", placeholder: "Search name, URL, username, owner…", value: state.query, autocomplete: "off" });
  const ownerSel = isAdmin()
    ? el("select", { title: "Filter by who added it", onchange: (e) => { state.owner = e.target.value; draw(); } },
        el("option", { value: "" }, "Everyone's endpoints"),
        el("option", { value: String(state.me.id) }, "Added by me"),
        state.users.filter((u) => u.id !== state.me.id).map((u) => el("option", { value: String(u.id) }, `Added by ${u.name}`)))
    : null;
  if (ownerSel) ownerSel.value = state.owner;

  const chips = el("div.chips");
  const list = el("ul.cards");
  const empty = el("div.empty.hidden",
    el("div.empty-art", icon("i-shield")),
    el("h2", isAdmin() ? "No endpoints yet" : "Nothing here yet"),
    el("p", isAdmin() ? "Add an application's URL, username and password, then choose which developers or testers can use it." : "Your admin hasn't shared any endpoints with you yet. You can also add your own."),
    el("button.btn.primary", { onclick: () => endpointDialog(null) }, icon("i-plus"), "Add endpoint")
  );
  const noMatch = el("p.muted.center.hidden", { style: { "margin-top": "40px" } }, "No endpoints match your filters.");

  function draw() {
    chips.replaceChildren();
    const mk = (label, value, count, color) =>
      chips.append(el("button.chip" + (state.group === value ? ".active" : ""), { onclick: () => { state.group = value; draw(); } },
        color ? el("span.dot", { style: { background: color } }) : null, label, el("span.count", count)));
    if (Object.keys(groups).length) {
      mk("All", "", eps.length);
      Object.keys(groups).sort().forEach((g) => mk(g, g, groups[g], accentFor(g)));
    }
    const q = state.query.trim().toLowerCase();
    const filtered = eps
      .filter((e) => !state.group || e.group === state.group)
      .filter((e) => !state.owner || String(e.owner?.id) === state.owner)
      .filter((e) => !q || [e.name, e.url, e.username, e.group, e.notes, e.owner?.name].some((f) => (f || "").toLowerCase().includes(q)))
      .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name));
    list.replaceChildren(...filtered.map(endpointCard));
    empty.classList.toggle("hidden", eps.length > 0);
    noMatch.classList.toggle("hidden", !(eps.length && !filtered.length));
  }
  search.addEventListener("input", () => { state.query = search.value; draw(); });
  search.addEventListener("keydown", (e) => e.key === "Enter" && list.querySelector(".card-ep")?.click());

  const helperBanner = !state.helper
    ? el("div.callout.info", icon("i-bolt"), el("span.grow", "Install the autofill helper once so “Open & sign in” fills usernames and passwords for you."), el("a.btn.sm", { href: "#/account" }, "Install helper"))
    : null;

  renderShell("Endpoints",
    el("div.page",
      el("div.page-head",
        el("div", el("h1", "Endpoints"), el("p", isAdmin() ? "Every endpoint saved by anyone in your team." : "Applications you can sign in to.")),
        el("div.actions", el("button.btn.primary", { onclick: () => endpointDialog(null) }, icon("i-plus"), "Add endpoint"))
      ),
      helperBanner,
      stats,
      el("div.toolbar", el("div.search", icon("i-search"), search, el("kbd", "/")), ownerSel),
      chips, list, empty, noMatch
    )
  );
  draw();
}

// ----- reveal -----
async function revealDialog(ep) {
  await guard(async () => {
    const r = await api("POST", `/api/endpoints/${ep.id}/reveal`);
    const pwCode = el("code", "•".repeat(Math.min(16, r.password.length || 8)));
    let shown = false;
    const m = modal(ep.name,
      el("div",
        el("div.reveal",
          el("b", "Username"), el("code", r.username || "—"), el("button.icon-btn", { title: "Copy", onclick: () => copyText(r.username, "Username") }, icon("i-copy")),
          el("b", "Password"), pwCode,
          el("div", { style: { display: "flex" } },
            el("button.icon-btn", { title: "Show / hide", onclick: () => { shown = !shown; pwCode.textContent = shown ? r.password || "—" : "•".repeat(Math.min(16, r.password.length || 8)); } }, icon("i-eye")),
            el("button.icon-btn", { title: "Copy", onclick: () => copyText(r.password, "Password") }, icon("i-copy")))
        ),
        el("p.muted", { style: { "font-size": "12px", margin: "14px 0 8px" } }, "This view is recorded in the audit log and closes automatically in 30 seconds.")
      ),
      [el("span.spacer"), el("button.btn.primary", { onclick: () => m.close() }, "Done")],
      { small: true }
    );
    setTimeout(() => m.close(), 30000);
  });
}

// ----- add / edit -----
function endpointDialog(ep) {
  const editing = !!ep;
  const groups = [...new Set(state.endpoints.map((e) => e.group).filter(Boolean))].sort();
  const dl = el("datalist#groupOptions", groups.map((g) => el("option", { value: g })));
  const f = {
    name: el("input", { required: true, value: ep?.name || "", placeholder: "e.g. Tiles – Admin portal" }),
    group: el("input", { value: ep?.group || state.group || "", placeholder: "Production, UAT, Dev…", list: "groupOptions" }),
    url: el("input", { required: true, value: ep?.url || "", placeholder: "https://app.example.com/login" }),
    username: el("input", { value: ep?.username || "", autocomplete: "off" }),
    autoSubmit: el("input", { type: "checkbox", checked: !!ep?.autoSubmit }),
    extraHosts: el("input", { value: (ep?.extraHosts || []).join(", "), placeholder: "login.microsoftonline.com, sso.example.com" }),
    notes: el("textarea", { rows: 2, value: ep?.notes || "", placeholder: "Optional" }),
  };
  f.group.setAttribute("list", "groupOptions");
  const pw = passwordInput("epPass", { placeholder: editing ? (ep.hasPassword ? "•••••••• (unchanged)" : "No password saved") : "" });
  let pwDirty = false;
  pw.input.addEventListener("input", () => (pwDirty = true));

  // access editor (admin)
  let access = (ep?.access || []).map((a) => ({ ...a }));
  const accessBox = el("div");
  function subjectLabel(s) {
    if (s === "role:developer") return ["All developers", "Everyone with the Developer role"];
    if (s === "role:tester") return ["All testers", "Everyone with the Tester role"];
    const u = state.users.find((x) => `user:${x.id}` === s);
    return u ? [u.name, `@${u.username} · ${ROLE_LABEL[u.role]}`] : [s, ""];
  }
  function drawAccess() {
    const rows = access.map((a, i) => {
      const [name, sub] = subjectLabel(a.subject);
      const lvl = el("select", { onchange: (e) => (a.level = e.target.value) }, el("option", { value: "use" }, "Use only (autofill)"), el("option", { value: "view" }, "Use + view password"));
      lvl.value = a.level;
      return el("div.access-row", el("div.who", name, el("small", sub)), lvl,
        el("button.icon-btn", { type: "button", title: "Remove access", onclick: () => { access.splice(i, 1); drawAccess(); } }, icon("i-x")));
    });
    const taken = new Set(access.map((a) => a.subject));
    const opts = [
      ["role:developer", "All developers"],
      ["role:tester", "All testers"],
      ...state.users.filter((u) => u.role !== "admin" && u.active).map((u) => [`user:${u.id}`, `${u.name} (@${u.username}, ${ROLE_LABEL[u.role]})`]),
    ].filter(([s]) => !taken.has(s));
    const who = el("select", el("option", { value: "" }, opts.length ? "Give access to…" : "Everyone already has access"), opts.map(([v, l]) => el("option", { value: v }, l)));
    const lvl = el("select", el("option", { value: "use" }, "Use only"), el("option", { value: "view" }, "Use + view password"));
    const add = el("button.btn", { type: "button", onclick: () => { if (!who.value) return; access.push({ subject: who.value, level: lvl.value }); drawAccess(); } }, icon("i-plus"), "Add");
    accessBox.replaceChildren(
      rows.length ? el("div.access-list", rows) : el("p.muted", { style: { margin: "0 0 12px", "font-size": "13px" } }, "Private: only admins" + (ep && ep.owner && ep.owner.id !== state.me.id ? ` and ${ep.owner.name} (who added it)` : "") + " can see this endpoint."),
      el("div.access-add", who, lvl, add),
      el("small.muted", { style: { display: "block", "margin-top": "8px" } }, "“Use only” lets people open and auto-sign-in, but the password is never shown to them in the app.")
    );
  }
  if (isAdmin()) drawAccess();

  const form = el("form#epForm",
    { onsubmit: (e) => {
        e.preventDefault();
        save(e.submitter);
      } },
    dl,
    el("div.grid-2", field(el("span", "Name ", el("b.req", "*")), f.name), field("Group / environment", f.group)),
    field(el("span", "Endpoint URL ", el("b.req", "*")), f.url, "The login page address. It opens when someone clicks “Open & sign in”."),
    el("div.grid-2",
      field("Username", f.username),
      el("label.field", el("span", "Password"), pw.group, strengthMeter(pw.input))
    ),
    el("label.switch", f.autoSubmit, el("span.slider"), el("span", el("b", "Sign in automatically"), el("br"), el("span.muted", "Click the login button after filling"))),
    field("Also fill on these domains (SSO)", f.extraHosts, "Comma separated. Only needed when the app sends you to another domain to sign in."),
    field("Notes", f.notes),
    isAdmin() ? [el("div.section-title", icon("i-users"), "Who can use this endpoint"), accessBox] : null
  );

  async function save(btn) {
    await guard(async () => {
      const body = {
        name: f.name.value, group: f.group.value, url: f.url.value, username: f.username.value,
        autoSubmit: f.autoSubmit.checked, extraHosts: f.extraHosts.value, notes: f.notes.value,
      };
      if (!editing || pwDirty) body.password = pw.input.value;
      if (isAdmin()) body.access = access;
      if (editing) await api("PUT", `/api/endpoints/${ep.id}`, body);
      else await api("POST", "/api/endpoints", body);
      m.close();
      toast(editing ? "Endpoint saved" : "Endpoint added");
      await loadEndpoints();
      renderEndpoints();
    }, btn);
  }

  const del = editing
    ? el("button.btn.danger", { type: "button", onclick: async () => {
        if (!(await confirmBox("Delete endpoint?", `“${ep.name}” will be removed for everyone who has access. This can't be undone.`, "Delete"))) return;
        await guard(async () => {
          await api("DELETE", `/api/endpoints/${ep.id}`);
          m.close();
          toast("Endpoint deleted");
          await loadEndpoints();
          renderEndpoints();
        });
      } }, "Delete")
    : null;
  const m = modal(editing ? `Edit ${ep.name}` : "Add endpoint", form, [
    del, el("span.spacer"),
    el("button.btn", { type: "button", onclick: () => m.close() }, "Cancel"),
    el("button.btn.primary", { type: "submit", form: "epForm" }, editing ? "Save changes" : "Add endpoint"),
  ]);
}

// ---------------- users page (admin) ----------------
function renderUsers() {
  const rows = state.users.map((u) =>
    el("tr",
      el("td", el("div.user-cell", el("div.avatar", { style: { background: avatarBg(u.username) } }, initials(u.name)), el("div", el("b", u.name), el("span.sub", "@" + u.username)))),
      el("td", roleBadge(u.role)),
      el("td", el("span.status" + (u.active ? "" : ".off"), u.active ? (u.mustChange ? "Active · must set password" : "Active") : "Disabled")),
      el("td.hide-sm", u.endpointCount),
      el("td.hide-sm", el("span", u.lastLogin ? timeAgo(u.lastLogin) : "Never"), el("span.sub", "Joined " + new Date(u.createdAt).toLocaleDateString())),
      el("td", el("div.row-actions",
        el("button.btn.sm", { onclick: () => userDialog(u) }, icon("i-edit"), "Edit"),
        el("button.btn.sm", { onclick: () => resetPasswordDialog(u) }, icon("i-key"), "Reset password"),
        u.id !== state.me.id ? el("button.icon-btn", { title: "Delete user", onclick: () => deleteUser(u) }, icon("i-x")) : null
      ))
    )
  );
  renderShell("Users & roles",
    el("div.page",
      el("div.page-head",
        el("div", el("h1", "Users & roles"), el("p", "Admins see everything. Developers and testers see only endpoints shared with them, plus the ones they add.")),
        el("div.actions", el("button.btn.primary", { onclick: () => userDialog(null) }, icon("i-plus"), "Add user"))
      ),
      el("div.table-card", el("table",
        el("thead", el("tr", el("th", "User"), el("th", "Role"), el("th", "Status"), el("th.hide-sm", "Endpoints added"), el("th.hide-sm", "Last sign-in"), el("th"))),
        el("tbody", rows)
      ))
    )
  );
}

function userDialog(u) {
  const editing = !!u;
  const name = el("input", { required: true, value: u?.name || "", placeholder: "Full name" });
  const username = el("input", { required: true, value: u?.username || "", disabled: editing, placeholder: "e.g. priya.dev", autocomplete: "off" });
  const role = el("select", Object.entries(ROLE_LABEL).map(([v, l]) => el("option", { value: v }, l)));
  role.value = u?.role || "developer";
  const active = el("input", { type: "checkbox", checked: u ? u.active : true });
  const pw = passwordInput("uPass", { required: !editing, minLength: 8, placeholder: "Temporary password" });
  const roleHelp = el("small", "");
  const updHelp = () => (roleHelp.textContent = { admin: "Full access: all endpoints, users and the audit log.", developer: "Sees endpoints shared with Developers or with them, and the ones they add.", tester: "Sees endpoints shared with Testers or with them, and the ones they add." }[role.value]);
  role.addEventListener("change", updHelp);
  updHelp();
  const form = el("form#userForm",
    { onsubmit: (e) => {
        e.preventDefault();
        guard(async () => {
          if (editing) await api("PUT", `/api/users/${u.id}`, { name: name.value, role: role.value, active: active.checked });
          else await api("POST", "/api/users", { name: name.value, username: username.value, role: role.value, password: pw.input.value });
          m.close();
          toast(editing ? "User updated" : `User created. Share the temporary password with ${name.value}.`);
          await loadUsers();
          renderUsers();
        }, e.submitter);
      } },
    el("div.grid-2", field("Name", name), field("Username", username)),
    el("label.field", el("span", "Role"), role, roleHelp),
    editing
      ? el("label.switch", active, el("span.slider"), el("span", el("b", "Account active"), el("br"), el("span.muted", "Disabled users can't sign in")))
      : el("label.field", el("span", "Temporary password"), pw.group, el("small", "They'll be asked to choose their own password at first sign-in."))
  );
  const m = modal(editing ? `Edit ${u.name}` : "Add user", form, [el("span.spacer"), el("button.btn", { type: "button", onclick: () => m.close() }, "Cancel"), el("button.btn.primary", { type: "submit", form: "userForm" }, editing ? "Save" : "Create user")], { small: true });
}

function resetPasswordDialog(u) {
  const pw = passwordInput("rPass", { required: true, minLength: 8 });
  const form = el("form#resetForm",
    { onsubmit: (e) => {
        e.preventDefault();
        guard(async () => {
          await api("POST", `/api/users/${u.id}/reset-password`, { password: pw.input.value });
          m.close();
          toast(`Password reset. ${u.name} must choose a new one at next sign-in.`);
        }, e.submitter);
      } },
    el("p.muted", { style: { margin: "0 0 14px" } }, `${u.name} will be signed out everywhere and must set a new password after signing in with this one.`),
    el("label.field", el("span", "New temporary password"), pw.group)
  );
  const m = modal(`Reset password: ${u.name}`, form, [el("span.spacer"), el("button.btn", { type: "button", onclick: () => m.close() }, "Cancel"), el("button.btn.primary", { type: "submit", form: "resetForm" }, "Reset password")], { small: true });
}

async function deleteUser(u) {
  if (!(await confirmBox("Delete user?", `${u.name} (@${u.username}) will lose access immediately. Endpoints they added will move to you.`, "Delete user"))) return;
  await guard(async () => {
    await api("DELETE", `/api/users/${u.id}`);
    toast("User deleted");
    await Promise.all([loadUsers(), loadEndpoints()]);
    renderUsers();
  });
}

// ---------------- audit page (admin) ----------------
const ACTION_LABEL = {
  "login": "Signed in", "login.failed": "Failed sign-in", "logout": "Signed out", "password.changed": "Changed password",
  "endpoint.create": "Added endpoint", "endpoint.update": "Edited endpoint", "endpoint.update+password": "Changed endpoint password",
  "endpoint.delete": "Deleted endpoint", "endpoint.access": "Changed access", "endpoint.reveal": "Viewed password",
  "endpoint.open": "Opened endpoint", "endpoint.autofill": "Auto-filled login", "user.create": "Created user", "user.update": "Updated user",
  "user.reset_password": "Reset user password", "user.delete": "Deleted user", "setup.admin_created": "Created first admin",
};
async function renderAudit() {
  const { audit } = await api("GET", "/api/audit?limit=500");
  const search = el("input", { type: "search", placeholder: "Filter by user, action or endpoint…" });
  const tbody = el("tbody");
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    tbody.replaceChildren(...audit
      .filter((a) => !q || [a.username, a.action, ACTION_LABEL[a.action], a.target, a.targetName, a.ip].some((f) => (f || "").toLowerCase().includes(q)))
      .map((a) => el("tr",
        el("td", el("span", timeAgo(a.at)), el("span.sub", fmtDate(a.at))),
        el("td", a.username || "—"),
        el("td", el("span.audit-action" + (a.action === "login.failed" ? ".bad" : a.action === "endpoint.reveal" || a.action.startsWith("user.") ? ".warn" : ""), ACTION_LABEL[a.action] || a.action)),
        el("td", a.targetName ? el("span", el("b", a.targetName), el("span.sub", a.target)) : a.target),
        el("td.hide-sm", el("span.sub", a.ip))
      )));
  };
  search.addEventListener("input", draw);
  renderShell("Audit log",
    el("div.page",
      el("div.page-head", el("div", el("h1", "Audit log"), el("p", "Who signed in, opened, viewed or changed what (latest 500 events)."))),
      el("div.toolbar", { style: { "margin-bottom": "16px" } }, el("div.search", icon("i-search"), search)),
      el("div.table-card", el("table", el("thead", el("tr", el("th", "When"), el("th", "User"), el("th", "Action"), el("th", "Endpoint / detail"), el("th.hide-sm", "IP"))), tbody))
    )
  );
  draw();
}

// ---------------- account page ----------------
function renderAccount() {
  const pw = passwordInput("acPass", { required: true, minLength: 8 });
  const form = el("form",
    { onsubmit: (e) => {
        e.preventDefault();
        const f = e.target;
        if (pw.input.value !== f.np2.value) return toast("New passwords don't match", true);
        guard(async () => {
          await api("POST", "/api/me/password", { currentPassword: f.cur.value, newPassword: pw.input.value });
          f.reset();
          toast("Password changed");
        }, f.querySelector("button[type=submit]"));
      } },
    field("Current password", el("input", { name: "cur", type: "password", required: true, autocomplete: "current-password" })),
    el("div.grid-2", el("label.field", el("span", "New password"), pw.group, strengthMeter(pw.input)), field("Confirm new password", el("input", { name: "np2", type: "password", required: true, minLength: 8 }))),
    el("button.btn.primary", { type: "submit" }, "Change password")
  );
  detectHelper();
  const step = (n, ...content) => el("li", { style: { "margin-bottom": "8px" } }, ...content);
  renderShell("My account",
    el("div.page",
      el("div.page-head", el("div", el("h1", "My account"), el("p", `Signed in as @${state.me.username}`))),
      el("div.card",
        el("h3", "Autofill helper"),
        state.helper
          ? el("div.callout.info", icon("i-check"), el("span", `Helper v${state.helper} is installed and connected. “Open & sign in” will fill logins automatically.`))
          : el("div.callout.warn", icon("i-alert"), el("span", "Not installed in this browser. Without it, endpoints open but you must type the login yourself.")),
        el("p.muted", { style: { "font-size": "13px", margin: "0 0 10px" } }, "Browsers don't let a website type into another website's login form, so a tiny helper does the filling. It has no screen and stores nothing. It only receives a one-time code from this app when you click “Open & sign in”."),
        el("ol", { style: { "padding-left": "20px", margin: "0 0 14px", "font-size": "13.5px" } },
          step(1, el("a.btn.sm", { href: "/downloads/endpoint-vault-helper.zip", download: "" }, icon("i-download"), "Download helper (.zip)"), " and extract it to a permanent folder, e.g. ", el("code", "C:\\EndpointVaultHelper")),
          step(2, "Open ", el("code", "chrome://extensions"), " (Edge: ", el("code", "edge://extensions"), ") and turn on ", el("b", "Developer mode"), "."),
          step(3, "Click ", el("b", "Load unpacked"), " and choose that folder."),
          step(4, "Reload this page. The first time you click “Open & sign in”, allow the helper for this site.")
        )
      ),
      el("div.card", el("h3", "Change password"), form)
    )
  );
}

// ---------------- router / boot ----------------
async function route() {
  if (!state.me) return;
  if (state.me.mustChange) return renderForceChange();
  const h = location.hash || "#/endpoints";
  try {
    if (h.startsWith("#/users") && isAdmin()) {
      await loadUsers();
      renderUsers();
    } else if (h.startsWith("#/audit") && isAdmin()) {
      await renderAudit();
    } else if (h.startsWith("#/account")) {
      renderAccount();
    } else {
      await Promise.all([loadEndpoints(), loadUsers()]);
      renderEndpoints();
    }
  } catch (e) {
    if (state.me) toast(e.message, true);
  }
}
window.addEventListener("hashchange", () => {
  $("#modalRoot").replaceChildren();
  route();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !$("#modalRoot").children.length) {
    const s = $(".search input");
    if (s) {
      e.preventDefault();
      s.focus();
    }
  }
});
// Refresh the list when coming back to the tab (others may have shared new endpoints).
let lastFocusLoad = Date.now();
window.addEventListener("focus", () => {
  if (!state.me || $("#modalRoot").children.length || Date.now() - lastFocusLoad < 15000) return;
  lastFocusLoad = Date.now();
  if ((location.hash || "#/endpoints").startsWith("#/endpoints")) route();
});

async function start() {
  detectHelper();
  await route();
}

(async function boot() {
  try {
    const { needsSetup } = await api("GET", "/api/setup");
    if (needsSetup) return renderSetup();
    const r = await fetch("/api/me", { credentials: "same-origin" });
    if (!r.ok) return renderLogin();
    state.me = (await r.json()).user;
    start();
  } catch (e) {
    $("#app").replaceChildren(el("div.auth", el("div.auth-card", el("h1", "Can't reach the server"), el("p", e.message))));
  }
})();
