import { useState } from "react";
import { api } from "../api.js";
import { useApp } from "../AppContext.jsx";
import Shell from "../components/Shell.jsx";
import { Callout, Field, Icon, PasswordInput, useUI } from "../components/ui.jsx";

export default function Account() {
  const { me, setMe, helper } = useApp();
  const { toast, guard } = useUI();
  const [f, setF] = useState({ cur: "", pw: "", confirm: "" });
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    await guard(async () => {
      if (f.pw !== f.confirm) throw new Error("New passwords don't match");
      const r = await api("POST", "/api/me/password", { currentPassword: f.cur, newPassword: f.pw });
      setMe(r.user);
      setF({ cur: "", pw: "", confirm: "" });
      toast("Password changed");
    });
    setBusy(false);
  }

  return (
    <Shell title="My account">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>My account</h1>
            <p>Signed in as @{me.username}</p>
          </div>
        </div>

        <div className="card">
          <h3>Autofill helper</h3>
          {helper ? (
            <Callout icon="i-check">
              <span>Helper v{helper} is installed and connected. “Open &amp; sign in” will fill logins automatically.</span>
            </Callout>
          ) : (
            <Callout kind="warn" icon="i-alert">
              <span>Not installed in this browser. Without it, endpoints open but you must type the login yourself.</span>
            </Callout>
          )}
          <p className="muted helper-why">
            Browsers don't let a website type into another website's login form, so a tiny helper does the filling. It has no screen and stores nothing. It only
            receives a one-time code from this app when you click “Open &amp; sign in”.
          </p>
          <ol className="steps">
            <li>
              <a className="btn sm" href="/downloads/endpoint-vault-helper.zip" download>
                <Icon id="i-download" />
                Download helper (.zip)
              </a>{" "}
              and extract it to a permanent folder, e.g. <code>C:\EndpointVaultHelper</code>
            </li>
            <li>
              Open <code>chrome://extensions</code> (Edge: <code>edge://extensions</code>) and turn on <b>Developer mode</b>.
            </li>
            <li>
              Click <b>Load unpacked</b> and choose that folder.
            </li>
            <li>Reload this page. The first time you click “Open &amp; sign in”, allow the helper for this site.</li>
          </ol>
        </div>

        <div className="card">
          <h3>Change password</h3>
          <form onSubmit={submit}>
            <Field label="Current password">
              <input type="password" required autoComplete="current-password" value={f.cur} onChange={(e) => setF({ ...f, cur: e.target.value })} />
            </Field>
            <div className="grid-2">
              <Field label="New password">
                <PasswordInput required minLength={8} value={f.pw} onChange={(v) => setF({ ...f, pw: v })} meter />
              </Field>
              <Field label="Confirm new password">
                <input type="password" required minLength={8} value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
              </Field>
            </div>
            <button className="btn primary" type="submit" disabled={busy}>
              Change password
            </button>
          </form>
        </div>
      </div>
    </Shell>
  );
}
