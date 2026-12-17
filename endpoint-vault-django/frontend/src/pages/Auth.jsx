import { useRef, useState } from "react";
import { api } from "../api.js";
import { Callout, Field, Icon, PasswordInput, useUI } from "../components/ui.jsx";

function AuthCard({ title, subtitle, icon, cardRef, children }) {
  return (
    <div className="auth">
      <div className="auth-card" ref={cardRef}>
        <div className="auth-icon">
          <Icon id={icon} />
        </div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        {children}
      </div>
    </div>
  );
}

function useSubmit(fn) {
  const { guard } = useUI();
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e) => {
    e.preventDefault();
    setBusy(true);
    await guard(fn);
    setBusy(false);
  };
  return [busy, onSubmit];
}

export function Setup({ onDone }) {
  const { toast } = useUI();
  const [f, setF] = useState({ name: "", username: "", password: "", confirm: "" });
  const set = (k) => (e) => setF({ ...f, [k]: e.target ? e.target.value : e });
  const [busy, onSubmit] = useSubmit(async () => {
    if (f.password !== f.confirm) throw new Error("Passwords don't match");
    const r = await api("POST", "/api/setup", { name: f.name, username: f.username, password: f.password });
    toast("Admin account created");
    onDone(r.user);
  });
  return (
    <AuthCard title="Welcome to Endpoint Vault" subtitle="Manage application logins for your team, with role-based access." icon="i-shield">
      <form onSubmit={onSubmit}>
        <Callout icon="i-shield">
          <span>First-time setup: create the administrator account.</span>
        </Callout>
        <Field label="Your name">
          <input required value={f.name} onChange={set("name")} placeholder="e.g. Ravi Kumar" autoFocus />
        </Field>
        <Field label="Admin username">
          <input required value={f.username} onChange={set("username")} autoComplete="username" placeholder="admin" />
        </Field>
        <Field label="Password">
          <PasswordInput required minLength={8} value={f.password} onChange={set("password")} meter />
        </Field>
        <Field label="Confirm password">
          <input type="password" required minLength={8} value={f.confirm} onChange={set("confirm")} />
        </Field>
        <button className="btn primary block" type="submit" disabled={busy}>
          Create admin account
        </button>
      </form>
    </AuthCard>
  );
}

export function Login({ onDone }) {
  const card = useRef(null);
  const pwRef = useRef(null);
  const [f, setF] = useState({ username: "", password: "" });
  const [busy, onSubmit] = useSubmit(async () => {
    try {
      const r = await api("POST", "/api/login", f);
      onDone(r.user);
    } catch (err) {
      card.current.classList.remove("shake");
      void card.current.offsetWidth;
      card.current.classList.add("shake");
      pwRef.current?.select();
      throw err;
    }
  });
  return (
    <AuthCard title="Sign in" subtitle="Endpoint Vault · secure team logins" icon="i-lock" cardRef={card}>
      <form onSubmit={onSubmit}>
        <Field label="Username">
          <input required autoFocus autoComplete="username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
        </Field>
        <Field label="Password">
          <input ref={pwRef} type="password" required autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
        <button className="btn primary block" type="submit" disabled={busy}>
          Sign in
        </button>
      </form>
    </AuthCard>
  );
}

export function ForceChange({ me, onDone, onLogout }) {
  const { toast } = useUI();
  const [f, setF] = useState({ cur: "", pw: "", confirm: "" });
  const [busy, onSubmit] = useSubmit(async () => {
    if (f.pw !== f.confirm) throw new Error("Passwords don't match");
    const r = await api("POST", "/api/me/password", { currentPassword: f.cur, newPassword: f.pw });
    toast("Password updated");
    onDone(r.user);
  });
  return (
    <AuthCard title="Set your password" subtitle={`Signed in as ${me.username}`} icon="i-key">
      <form onSubmit={onSubmit}>
        <Callout kind="warn" icon="i-alert">
          <span>Your admin gave you a temporary password. Choose your own password to continue.</span>
        </Callout>
        <Field label="Temporary password">
          <input type="password" required autoFocus autoComplete="current-password" value={f.cur} onChange={(e) => setF({ ...f, cur: e.target.value })} />
        </Field>
        <Field label="New password">
          <PasswordInput required minLength={8} value={f.pw} onChange={(v) => setF({ ...f, pw: v })} meter />
        </Field>
        <Field label="Confirm new password">
          <input type="password" required minLength={8} value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </Field>
        <button className="btn primary block" type="submit" disabled={busy}>
          Save and continue
        </button>
        <button className="btn block mt-8" type="button" onClick={onLogout}>
          Sign out
        </button>
      </form>
    </AuthCard>
  );
}
