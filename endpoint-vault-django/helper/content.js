// Endpoint Vault Helper – content script (every page/frame).
// 1) On the Endpoint Vault web app it acts as a bridge: the app asks it to open an endpoint
//    with a one-time code.
// 2) On the opened application page it receives that login (only if the page's domain
//    matches the endpoint) and fills the form.
(() => {
  if (window.__endpointVaultHelper) return;
  window.__endpointVaultHelper = true;

  // ---------- bridge on the Endpoint Vault web app ----------
  if (window === window.top && document.querySelector('meta[name="endpoint-vault"]')) {
    const version = chrome.runtime.getManifest().version;
    document.documentElement.setAttribute("data-ev-helper", version);
    window.postMessage({ source: "ev-helper", type: "ready", version }, location.origin);
    window.addEventListener("message", async (e) => {
      if (e.source !== window || e.origin !== location.origin || e.data?.source !== "ev-app" || e.data.type !== "launch") return;
      const { token, url, extraHosts } = e.data;
      if (typeof token !== "string" || typeof url !== "string") return;
      try {
        let ok = await chrome.runtime.sendMessage({ type: "isApproved" });
        if (!ok?.approved) {
          if (!confirm("Allow the Endpoint Vault at " + location.origin + " to open applications and fill your logins?")) return;
          await chrome.runtime.sendMessage({ type: "approve" });
        }
        const r = await chrome.runtime.sendMessage({ type: "launch", token, url, extraHosts });
        if (r?.error) window.postMessage({ source: "ev-helper", type: "error", message: r.error }, location.origin);
      } catch {
        window.postMessage({ source: "ev-helper", type: "error", message: "Autofill helper was updated. Reload this page." }, location.origin);
      }
    });
    return;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isTop = window === window.top;

  // ---------- page helpers ----------

  const allInputs = (root = document, acc = []) => {
    root.querySelectorAll("input").forEach((i) => acc.push(i));
    root.querySelectorAll("*").forEach((el) => el.shadowRoot && allInputs(el.shadowRoot, acc));
    return acc;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0" && !el.disabled && !el.readOnly;
  };
  const userTypes = ["text", "email", "tel", "", "username"];
  const hint = (i) =>
    [i.name, i.id, i.autocomplete, i.placeholder, i.getAttribute("aria-label"), typeof i.className === "string" ? i.className : ""].join(" ");
  const userish = (i) =>
    userTypes.includes(i.type) && /user|usr|login|e-?mail|account|name|ident|uid|mail|logon|signin|admin|emp/i.test(hint(i));
  const notSearch = (i) => !/search|captcha|otp|code|token|query/i.test(hint(i));

  function findFields() {
    const inputs = allInputs().filter(visible);
    const pws = inputs.filter((i) => i.type === "password");
    // Many login forms wrongly mark the password "new-password"; only avoid that on sign-up forms (2+ password boxes).
    const pw = pws.length > 1 ? pws.find((i) => !/new|confirm/i.test(hint(i))) || pws[0] : pws[0];
    let user = null;
    if (pw) {
      const before = inputs
        .slice(0, inputs.indexOf(pw))
        .filter((i) => userTypes.includes(i.type) && notSearch(i))
        .reverse();
      user = before.find(userish) || before[0] || null;
    } else {
      const cands = inputs.filter((i) => userTypes.includes(i.type) && notSearch(i));
      user = cands.find((i) => i.autocomplete === "username") || cands.find(userish) || null;
    }
    return { user, pw };
  }

  function setValue(el, value) {
    el.focus();
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value); // React/Angular/Vue friendly
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Unidentified" }));
    el.blur();
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  }

  function submitNear(el) {
    const scope = el.form || el.closest("form") || document;
    const btns = [...scope.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')].filter(visible);
    const btn =
      btns.find((b) => b.type === "submit") ||
      btns.find((b) => /log\s?in|sign\s?in|submit|continue|next|ok\b/i.test(`${b.textContent} ${b.value || ""} ${b.id || ""}`));
    if (btn) return btn.click();
    if (el.form?.requestSubmit) return el.form.requestSubmit();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  }

  // Sites that hide the login form behind a "Sign In" / "Login" button (modal dialogs, menus).
  function openLoginForm() {
    if (!isTop) return false;
    const re = /^\s*(sign\s?in|log\s?in|login|(admin|staff|client|member|user|employee)\s?(login|sign\s?in)|sign\s?in\s?\/\s?register|login\s?\/\s?register)\s*$/i;
    const cands = [...document.querySelectorAll('button, a, [role="button"]')].filter(
      (b) => visible(b) && re.test((b.textContent || "").trim() || b.getAttribute("aria-label") || "")
    );
    const btn = cands.find((b) => b.tagName !== "A") || cands[0];
    if (!btn) return false;
    btn.click();
    return true;
  }

  function hostAllowed(hosts, bases) {
    const host = location.hostname.toLowerCase();
    return hosts.includes(host) || bases.some((b) => host === b || host.endsWith("." + b));
  }

  // ---------- small in-page status message ----------

  function notify(text, ok = true) {
    if (!isTop) return chrome.runtime.sendMessage({ type: "notifyTop", text, ok }).catch(() => {});
    showToast(text, ok);
  }
  function showToast(text, ok) {
    let host = document.getElementById("__endpoint_manager_toast");
    if (!host) {
      host = document.createElement("div");
      host.id = "__endpoint_manager_toast";
      host.style.cssText = "position:fixed;z-index:2147483647;bottom:20px;right:20px;";
      host.attachShadow({ mode: "open" });
      document.documentElement.appendChild(host);
    }
    host.shadowRoot.innerHTML = `<div style="font:13px system-ui,Segoe UI,sans-serif;padding:10px 14px;border-radius:8px;
      color:#fff;background:${ok ? "#1f7a4d" : "#b3361f"};box-shadow:0 4px 16px rgba(0,0,0,.3);max-width:320px"></div>`;
    host.shadowRoot.firstChild.textContent = "🔐 " + text;
    clearTimeout(showToast.t);
    showToast.t = setTimeout(() => host.remove(), 4000);
  }

  // ---------- the fill loop ----------

  let running = false;

  // Returns {user, pass}. Keeps watching until the form shows up or `until` passes.
  async function fill({ username, password, autoSubmit, until, tryOpen }) {
    if (running) return { busy: true };
    running = true;
    try {
      let userDone = false, clickedNext = false, clickedOpen = !tryOpen;
      const start = Date.now();
      while (Date.now() < until) {
        const { user, pw } = findFields();

        if (!user && !pw && !clickedOpen && Date.now() - start > 1500) {
          clickedOpen = true;
          if (openLoginForm()) await sleep(700);
          continue;
        }
        if (user && username && user.value !== username) {
          setValue(user, username);
          userDone = true;
        } else if (user && username && user.value === username) {
          userDone = true;
        }
        if (pw && password) {
          if (pw.value !== password) setValue(pw, password);
          await sleep(300);
          // Some frameworks re-render and wipe the value once; put it back.
          if (user && username && user.isConnected && user.value !== username) setValue(user, username);
          if (pw.isConnected && pw.value !== password) setValue(pw, password);
          if (autoSubmit) {
            await sleep(250);
            submitNear(pw);
          }
          return { user: userDone, pass: true };
        }
        // Username-first logins (Microsoft, Google, Okta…): press Next once, then wait for the password box.
        if (userDone && !pw && autoSubmit && !clickedNext && user) {
          await sleep(300);
          submitNear(user);
          clickedNext = true;
        }
        if (userDone && !password) return { user: true, pass: false };
        await sleep(500);
      }
      return { user: userDone, pass: false };
    } finally {
      running = false;
    }
  }

  // ---------- tab opened from Endpoint Vault: ask for credentials ----------

  async function checkPending() {
    let creds;
    try {
      creds = await chrome.runtime.sendMessage({ type: "pendingCreds" });
    } catch {
      return; // extension reloaded / not available
    }
    if (!creds || creds.none) return;
    const r = await fill({ ...creds, tryOpen: true });
    if (r.busy) return;
    if (r.pass) {
      chrome.runtime.sendMessage({ type: "filled", pass: true }).catch(() => {});
      notify(`Filled ${creds.name}${creds.autoSubmit ? " – signing in…" : ""}`);
    } else if (r.user) {
      chrome.runtime.sendMessage({ type: "filled", pass: false }).catch(() => {});
      notify(`Username filled for ${creds.name}`);
    } else if (isTop) {
      notify(`Couldn't find the login form for ${creds.name}. Type it manually or try again from Endpoint Vault.`, false);
    }
  }

  // ---------- 2) "Fill now" / keyboard shortcut ----------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "ping") {
      sendResponse({ pong: true });
      return;
    }
    if (msg.type === "toast" && isTop) {
      showToast(msg.text, msg.ok);
      return;
    }
  });

  checkPending();
})();
