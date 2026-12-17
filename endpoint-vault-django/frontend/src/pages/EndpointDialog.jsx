import { useState } from "react";
import { api } from "../api.js";
import { useApp } from "../AppContext.jsx";
import { AsyncButton, Field, Icon, Modal, PasswordInput, useUI } from "../components/ui.jsx";
import { ROLE_LABEL } from "../utils.js";

function AccessEditor({ ep, access, setAccess }) {
  const { me, users } = useApp();
  const [who, setWho] = useState("");
  const [level, setLevel] = useState("use");

  const label = (s) => {
    if (s === "role:developer") return ["All developers", "Everyone with the Developer role"];
    if (s === "role:tester") return ["All testers", "Everyone with the Tester role"];
    const u = users.find((x) => `user:${x.id}` === s);
    return u ? [u.name, `@${u.username} · ${ROLE_LABEL[u.role]}`] : [s, ""];
  };
  const taken = new Set(access.map((a) => a.subject));
  const options = [
    ["role:developer", "All developers"],
    ["role:tester", "All testers"],
    ...users.filter((u) => u.role !== "admin" && u.active).map((u) => [`user:${u.id}`, `${u.name} (@${u.username}, ${ROLE_LABEL[u.role]})`]),
  ].filter(([s]) => !taken.has(s));

  return (
    <div>
      {access.length ? (
        <div className="access-list">
          {access.map((a, i) => {
            const [name, sub] = label(a.subject);
            return (
              <div className="access-row" key={a.subject}>
                <div className="who">
                  {name}
                  <small>{sub}</small>
                </div>
                <select value={a.level} onChange={(e) => setAccess(access.map((x, j) => (j === i ? { ...x, level: e.target.value } : x)))}>
                  <option value="use">Use only (autofill)</option>
                  <option value="view">Use + view password</option>
                </select>
                <button type="button" className="icon-btn" title="Remove access" onClick={() => setAccess(access.filter((_, j) => j !== i))}>
                  <Icon id="i-x" />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="muted access-empty">
          Private: only admins{ep && ep.owner && ep.owner.id !== me.id ? ` and ${ep.owner.name} (who added it)` : ""} can see this endpoint.
        </p>
      )}
      <div className="access-add">
        <select value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">{options.length ? "Give access to…" : "Everyone already has access"}</option>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <select value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="use">Use only</option>
          <option value="view">Use + view password</option>
        </select>
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (!who) return;
            setAccess([...access, { subject: who, level }]);
            setWho("");
          }}
        >
          <Icon id="i-plus" />
          Add
        </button>
      </div>
      <small className="muted block mt-8">“Use only” lets people open and auto-sign-in, but the password is never shown to them in the app.</small>
    </div>
  );
}

export default function EndpointDialog({ ep, defaultGroup, onClose }) {
  const { isAdmin, endpoints, loadEndpoints } = useApp();
  const { toast, guard, confirm } = useUI();
  const editing = !!ep;
  const [f, setF] = useState({
    name: ep?.name || "",
    group: ep?.group || defaultGroup || "",
    url: ep?.url || "",
    username: ep?.username || "",
    password: "",
    autoSubmit: !!ep?.autoSubmit,
    extraHosts: (ep?.extraHosts || []).join(", "),
    notes: ep?.notes || "",
  });
  const [pwDirty, setPwDirty] = useState(false);
  const [access, setAccess] = useState(() => (ep?.access || []).map((a) => ({ ...a })));
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const groups = [...new Set(endpoints.map((e) => e.group).filter(Boolean))].sort();

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    await guard(async () => {
      const body = { name: f.name, group: f.group, url: f.url, username: f.username, autoSubmit: f.autoSubmit, extraHosts: f.extraHosts, notes: f.notes };
      if (!editing || pwDirty) body.password = f.password;
      if (isAdmin) body.access = access;
      if (editing) await api("PUT", `/api/endpoints/${ep.id}`, body);
      else await api("POST", "/api/endpoints", body);
      toast(editing ? "Endpoint saved" : "Endpoint added");
      await loadEndpoints();
      onClose();
    });
    setBusy(false);
  }

  async function remove() {
    if (!(await confirm("Delete endpoint?", `“${ep.name}” will be removed for everyone who has access. This can't be undone.`, "Delete"))) return;
    await guard(async () => {
      await api("DELETE", `/api/endpoints/${ep.id}`);
      toast("Endpoint deleted");
      await loadEndpoints();
      onClose();
    });
  }

  return (
    <Modal
      title={editing ? `Edit ${ep.name}` : "Add endpoint"}
      onClose={onClose}
      footer={
        <>
          {editing && (
            <AsyncButton type="button" className="btn danger" onClick={remove}>
              Delete
            </AsyncButton>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="epForm" className="btn primary" disabled={busy}>
            {editing ? "Save changes" : "Add endpoint"}
          </button>
        </>
      }
    >
      <form id="epForm" onSubmit={save}>
        <datalist id="groupOptions">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
        <div className="grid-2">
          <Field label={<>Name <b className="req">*</b></>}>
            <input required value={f.name} onChange={set("name")} placeholder="e.g. Tiles – Admin portal" />
          </Field>
          <Field label="Group / environment">
            <input value={f.group} onChange={set("group")} placeholder="Production, UAT, Dev…" list="groupOptions" />
          </Field>
        </div>
        <Field label={<>Endpoint URL <b className="req">*</b></>} hint="The login page address. It opens when someone clicks “Open & sign in”.">
          <input required value={f.url} onChange={set("url")} placeholder="https://app.example.com/login" />
        </Field>
        <div className="grid-2">
          <Field label="Username">
            <input value={f.username} onChange={set("username")} autoComplete="off" />
          </Field>
          <Field label="Password">
            <PasswordInput
              value={f.password}
              onChange={(v) => (setF({ ...f, password: v }), setPwDirty(true))}
              placeholder={editing ? (ep.hasPassword ? "•••••••• (unchanged)" : "No password saved") : ""}
              meter
            />
          </Field>
        </div>
        <label className="switch">
          <input type="checkbox" checked={f.autoSubmit} onChange={set("autoSubmit")} />
          <span className="slider" />
          <span>
            <b>Sign in automatically</b>
            <br />
            <span className="muted">Click the login button after filling</span>
          </span>
        </label>
        <Field label="Also fill on these domains (SSO)" hint="Comma separated. Only needed when the app sends you to another domain to sign in.">
          <input value={f.extraHosts} onChange={set("extraHosts")} placeholder="login.microsoftonline.com, sso.example.com" />
        </Field>
        <Field label="Notes">
          <textarea rows={2} value={f.notes} onChange={set("notes")} placeholder="Optional" />
        </Field>
        {isAdmin && (
          <>
            <div className="section-title">
              <Icon id="i-users" />
              Who can use this endpoint
            </div>
            <AccessEditor ep={ep} access={access} setAccess={setAccess} />
          </>
        )}
      </form>
    </Modal>
  );
}
