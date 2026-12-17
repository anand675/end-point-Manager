import { useEffect, useState } from "react";
import { api } from "../api.js";
import { useApp } from "../AppContext.jsx";
import Shell from "../components/Shell.jsx";
import { Avatar, Field, Icon, Modal, PasswordInput, RoleBadge, useUI } from "../components/ui.jsx";
import { ROLE_HELP, ROLE_LABEL, timeAgo } from "../utils.js";

function UserDialog({ user, onClose }) {
  const { loadUsers } = useApp();
  const { toast, guard } = useUI();
  const editing = !!user;
  const [f, setF] = useState({ name: user?.name || "", username: user?.username || "", role: user?.role || "developer", active: user ? user.active : true, password: "" });
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    await guard(async () => {
      if (editing) await api("PUT", `/api/users/${user.id}`, { name: f.name, role: f.role, active: f.active });
      else await api("POST", "/api/users", { name: f.name, username: f.username, role: f.role, password: f.password });
      toast(editing ? "User updated" : `User created. Share the temporary password with ${f.name}.`);
      await loadUsers();
      onClose();
    });
    setBusy(false);
  }

  return (
    <Modal
      small
      title={editing ? `Edit ${user.name}` : "Add user"}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="userForm" disabled={busy}>
            {editing ? "Save" : "Create user"}
          </button>
        </>
      }
    >
      <form id="userForm" onSubmit={submit}>
        <div className="grid-2">
          <Field label="Name">
            <input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Full name" />
          </Field>
          <Field label="Username">
            <input required disabled={editing} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} placeholder="e.g. priya.dev" autoComplete="off" />
          </Field>
        </div>
        <Field label="Role" hint={ROLE_HELP[f.role]}>
          <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            {Object.entries(ROLE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        {editing ? (
          <label className="switch">
            <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
            <span className="slider" />
            <span>
              <b>Account active</b>
              <br />
              <span className="muted">Disabled users can't sign in</span>
            </span>
          </label>
        ) : (
          <Field label="Temporary password" hint="They'll be asked to choose their own password at first sign-in.">
            <PasswordInput required minLength={8} placeholder="Temporary password" value={f.password} onChange={(v) => setF({ ...f, password: v })} />
          </Field>
        )}
      </form>
    </Modal>
  );
}

function ResetDialog({ user, onClose }) {
  const { toast, guard } = useUI();
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    await guard(async () => {
      await api("POST", `/api/users/${user.id}/reset-password`, { password: pw });
      toast(`Password reset. ${user.name} must choose a new one at next sign-in.`);
      onClose();
    });
    setBusy(false);
  }
  return (
    <Modal
      small
      title={`Reset password: ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="resetForm" disabled={busy}>
            Reset password
          </button>
        </>
      }
    >
      <form id="resetForm" onSubmit={submit}>
        <p className="muted confirm-text">{user.name} will be signed out everywhere and must set a new password after signing in with this one.</p>
        <Field label="New temporary password">
          <PasswordInput required minLength={8} value={pw} onChange={setPw} />
        </Field>
      </form>
    </Modal>
  );
}

export default function Users() {
  const { me, users, loadUsers, loadEndpoints } = useApp();
  const { toast, guard, confirm } = useUI();
  const [dialog, setDialog] = useState(null);

  useEffect(() => {
    guard(loadUsers);
  }, [guard, loadUsers]);

  async function remove(u) {
    if (!(await confirm("Delete user?", `${u.name} (@${u.username}) will lose access immediately. Endpoints they added will move to you.`, "Delete user"))) return;
    await guard(async () => {
      await api("DELETE", `/api/users/${u.id}`);
      toast("User deleted");
      await Promise.all([loadUsers(), loadEndpoints()]);
    });
  }

  return (
    <Shell title="Users & roles">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Users &amp; roles</h1>
            <p>Admins see everything. Developers and testers see only endpoints shared with them, plus the ones they add.</p>
          </div>
          <div className="actions">
            <button className="btn primary" onClick={() => setDialog({ type: "user", user: null })}>
              <Icon id="i-plus" />
              Add user
            </button>
          </div>
        </div>
        <div className="table-card">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th className="hide-sm">Endpoints added</th>
                <th className="hide-sm">Last sign-in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div className="user-cell">
                      <Avatar seed={u.username} name={u.name} />
                      <div>
                        <b>{u.name}</b>
                        <span className="sub">@{u.username}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <RoleBadge role={u.role} />
                  </td>
                  <td>
                    <span className={"status" + (u.active ? "" : " off")}>{u.active ? (u.mustChange ? "Active · must set password" : "Active") : "Disabled"}</span>
                  </td>
                  <td className="hide-sm">{u.endpointCount}</td>
                  <td className="hide-sm">
                    <span>{u.lastLogin ? timeAgo(u.lastLogin) : "Never"}</span>
                    <span className="sub">Joined {new Date(u.createdAt).toLocaleDateString()}</span>
                  </td>
                  <td>
                    <div className="row-actions">
                      <button className="btn sm" onClick={() => setDialog({ type: "user", user: u })}>
                        <Icon id="i-edit" />
                        Edit
                      </button>
                      <button className="btn sm" onClick={() => setDialog({ type: "reset", user: u })}>
                        <Icon id="i-key" />
                        Reset password
                      </button>
                      {u.id !== me.id && (
                        <button className="icon-btn" title="Delete user" onClick={() => remove(u)}>
                          <Icon id="i-x" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {dialog?.type === "user" && <UserDialog user={dialog.user} onClose={() => setDialog(null)} />}
      {dialog?.type === "reset" && <ResetDialog user={dialog.user} onClose={() => setDialog(null)} />}
    </Shell>
  );
}
