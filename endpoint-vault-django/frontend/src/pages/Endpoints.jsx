import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import { useApp } from "../AppContext.jsx";
import Shell from "../components/Shell.jsx";
import { Avatar, Callout, Icon, Modal, useUI } from "../components/ui.jsx";
import { accentFor, hostOf, timeAgo, ts } from "../utils.js";
import EndpointDialog from "./EndpointDialog.jsx";

function accessSummary(ep) {
  if (!ep.access?.length) return "Private";
  const roles = ep.access.filter((a) => a.subject.startsWith("role:")).map((a) => (a.subject === "role:developer" ? "All developers" : "All testers"));
  const users = ep.access.filter((a) => a.subject.startsWith("user:")).length;
  return "Shared: " + [...roles, users ? `${users} user${users > 1 ? "s" : ""}` : null].filter(Boolean).join(", ");
}

function EndpointCard({ ep, onOpen, onReveal, onEdit }) {
  const { me, isAdmin } = useApp();
  const { copy } = useUI();
  const accent = accentFor(ep.group);
  const mine = ep.owner?.id === me.id;
  const levelTag =
    ep.level === "use" ? <span className="tag lvl-use">Use only</span>
    : ep.level === "view" ? <span className="tag lvl-view">Can view password</span>
    : ep.level === "owner" ? <span className="tag">Added by you</span>
    : null;

  const onClick = (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "user") return copy(ep.username, "Username");
    if (act === "reveal") return onReveal(ep);
    if (act === "edit") return onEdit(ep);
    onOpen(ep);
  };

  return (
    <li
      className="card-ep"
      tabIndex={0}
      title={`Open ${ep.url} and sign in`}
      style={accent ? { "--accent": accent } : undefined}
      onClick={onClick}
      onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen(ep)}
    >
      <div className="card-top">
        <Avatar seed={ep.name} name={ep.name} />
        <div className="info">
          <div className="ep-name">
            <span className="n">{ep.name}</span>
            {ep.group && <span className="badge">{ep.group}</span>}
          </div>
          <div className="meta">
            <span>
              <Icon id="i-user" />
              <span>{ep.username || "no username"}</span>
            </span>
            <span>
              <Icon id="i-open" />
              <span>{hostOf(ep.url) + (ep.lastUsed ? ` · ${timeAgo(ep.lastUsed)}` : "")}</span>
            </span>
          </div>
        </div>
      </div>
      <div className="tags">
        {levelTag}
        {isAdmin && <span className="tag">{accessSummary(ep)}</span>}
        {isAdmin && !mine && ep.owner && <span className="tag">Added by {ep.owner.name}</span>}
        {!ep.hasPassword && <span className="tag lvl-use">No password saved</span>}
      </div>
      <div className="card-actions">
        <button className="icon-btn" title="Copy username" data-act="user">
          <Icon id="i-user" />
        </button>
        {ep.canReveal && (
          <button className="icon-btn" title="Show password" data-act="reveal">
            <Icon id="i-key" />
          </button>
        )}
        {ep.canEdit && (
          <button className="icon-btn" title={isAdmin ? "Edit & manage access" : "Edit"} data-act="edit">
            <Icon id="i-edit" />
          </button>
        )}
        <button className="btn primary sm open" data-act="open">
          <Icon id="i-open" />
          Open &amp; sign in
        </button>
      </div>
    </li>
  );
}

function RevealDialog({ data, onClose }) {
  const { copy } = useUI();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(onClose, 30000);
    return () => clearTimeout(t);
  }, [onClose]);
  const dots = "•".repeat(Math.min(16, data.password.length || 8));
  return (
    <Modal small title={data.ep.name} onClose={onClose} footer={<><span className="spacer" /><button className="btn primary" onClick={onClose}>Done</button></>}>
      <div className="reveal">
        <b>Username</b>
        <code>{data.ep.username || "—"}</code>
        <button className="icon-btn" title="Copy" onClick={() => copy(data.ep.username, "Username")}>
          <Icon id="i-copy" />
        </button>
        <b>Password</b>
        <code>{shown ? data.password || "—" : dots}</code>
        <div className="flex">
          <button className="icon-btn" title="Show / hide" onClick={() => setShown((s) => !s)}>
            <Icon id="i-eye" />
          </button>
          <button className="icon-btn" title="Copy" onClick={() => copy(data.password, "Password")}>
            <Icon id="i-copy" />
          </button>
        </div>
      </div>
      <p className="muted small-note">This view is recorded in the audit log and closes automatically in 30 seconds.</p>
    </Modal>
  );
}

function NoHelperDialog({ ep, onClose }) {
  const { copy, guard } = useUI();
  return (
    <Modal
      small
      title={"Sign in to " + ep.name}
      onClose={onClose}
      footer={
        <>
          <Link className="btn" to="/account" onClick={onClose}>
            <Icon id="i-download" />
            How to install the helper
          </Link>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            OK
          </button>
        </>
      }
    >
      <Callout kind="warn" icon="i-alert">
        <span>The autofill helper isn't installed in this browser, so the login wasn't filled automatically. Install it once (2 minutes) to sign in with one click.</span>
      </Callout>
      {ep.canReveal ? (
        <div className="btn-row">
          <button className="btn" onClick={() => copy(ep.username, "Username")}>
            <Icon id="i-user" />
            Copy username
          </button>
          <button className="btn" onClick={() => guard(async () => copy((await api("POST", `/api/endpoints/${ep.id}/reveal`)).password, "Password"))}>
            <Icon id="i-key" />
            Copy password
          </button>
        </div>
      ) : (
        <p className="muted">You have “use only” access, so the password can't be shown. Install the helper to sign in.</p>
      )}
    </Modal>
  );
}

export default function Endpoints() {
  const { me, isAdmin, endpoints, setEndpoints, users, loadEndpoints, loadUsers, helper } = useApp();
  const { toast, guard } = useUI();
  const [group, setGroup] = useState("");
  const [owner, setOwner] = useState("");
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState(null); // {type:'edit'|'reveal'|'nohelper', ...}
  const searchRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    guard(() => Promise.all([loadEndpoints(), loadUsers()]));
  }, [guard, loadEndpoints, loadUsers]);

  // "/" focuses search
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.querySelector(".modal-backdrop")) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const groups = useMemo(() => {
    const g = {};
    endpoints.forEach((e) => e.group && (g[e.group] = (g[e.group] || 0) + 1));
    return g;
  }, [endpoints]);
  const activeGroup = groups[group] ? group : "";

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return endpoints
      .filter((e) => !activeGroup || e.group === activeGroup)
      .filter((e) => !owner || String(e.owner?.id) === owner)
      .filter((e) => !q || [e.name, e.url, e.username, e.group, e.notes, e.owner?.name].some((f) => (f || "").toLowerCase().includes(q)))
      .sort((a, b) => ts(b.lastUsed) - ts(a.lastUsed) || a.name.localeCompare(b.name));
  }, [endpoints, activeGroup, owner, query]);

  // ----- Open & sign in -----
  async function launch(ep) {
    const live = helper || document.documentElement.getAttribute("data-ev-helper");
    // Without the helper, open the tab inside the click so pop-up blockers allow it.
    const win = live ? null : window.open("about:blank", "_blank");
    try {
      const r = await api("POST", `/api/endpoints/${ep.id}/launch`);
      if (live) {
        window.postMessage({ source: "ev-app", type: "launch", token: r.token, url: r.url, extraHosts: r.extraHosts }, location.origin);
        toast(`Opening ${ep.name} and signing in…`);
      } else {
        if (win) {
          win.opener = null;
          win.location.href = r.url;
        } else window.open(r.url, "_blank", "noopener");
        setDialog({ type: "nohelper", ep });
      }
      setEndpoints((list) => list.map((e) => (e.id === ep.id ? { ...e, lastUsed: new Date().toISOString() } : e)));
    } catch (e) {
      win?.close();
      toast(e.message, true);
    }
  }

  const reveal = (ep) =>
    guard(async () => {
      const r = await api("POST", `/api/endpoints/${ep.id}/reveal`);
      setDialog({ type: "reveal", ep, password: r.password });
    });

  const recent = [...endpoints].filter((e) => e.lastUsed).sort((a, b) => ts(b.lastUsed) - ts(a.lastUsed))[0];
  const Stat = ({ icon, value, label, sm }) => (
    <div className="stat">
      <div className="stat-icon">
        <Icon id={icon} />
      </div>
      <div>
        <div className={"stat-val" + (sm ? " sm" : "")}>{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
  const closeDialog = () => setDialog(null);

  return (
    <Shell title="Endpoints">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Endpoints</h1>
            <p>{isAdmin ? "Every endpoint saved by anyone in your team." : "Applications you can sign in to."}</p>
          </div>
          <div className="actions">
            <button className="btn primary" onClick={() => setDialog({ type: "edit", ep: null })}>
              <Icon id="i-plus" />
              Add endpoint
            </button>
          </div>
        </div>

        {!helper && (
          <Callout icon="i-bolt">
            <span className="grow">Install the autofill helper once so “Open &amp; sign in” fills usernames and passwords for you.</span>
            <Link className="btn sm" to="/account">
              Install helper
            </Link>
          </Callout>
        )}

        <div className="stats">
          {isAdmin ? (
            <>
              <Stat icon="i-grid" value={endpoints.length} label="Endpoints" />
              <Stat icon="i-users" value={users.filter((u) => u.active).length} label="Active users" />
              <Stat icon="i-bolt" value={endpoints.filter((e) => e.access?.length).length} label="Shared with team" />
              <Stat icon="i-user" value={endpoints.filter((e) => e.owner?.id !== me.id).length} label="Added by team members" />
            </>
          ) : (
            <>
              <Stat icon="i-grid" value={endpoints.length} label="Endpoints you can use" />
              <Stat icon="i-user" value={endpoints.filter((e) => e.level === "owner").length} label="Added by you" />
              <Stat icon="i-bolt" value={Object.keys(groups).length} label="Groups / environments" />
              <Stat icon="i-open" value={recent ? `${recent.name} · ${timeAgo(recent.lastUsed)}` : "—"} label="Last opened" sm />
            </>
          )}
        </div>

        <div className="toolbar">
          <div className="search">
            <Icon id="i-search" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search name, URL, username, owner…"
              value={query}
              autoComplete="off"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && filtered[0] && launch(filtered[0])}
            />
            <kbd>/</kbd>
          </div>
          {isAdmin && (
            <select title="Filter by who added it" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Everyone's endpoints</option>
              <option value={String(me.id)}>Added by me</option>
              {users
                .filter((u) => u.id !== me.id)
                .map((u) => (
                  <option key={u.id} value={String(u.id)}>
                    Added by {u.name}
                  </option>
                ))}
            </select>
          )}
        </div>

        {Object.keys(groups).length > 0 && (
          <div className="chips">
            <button className={"chip" + (activeGroup === "" ? " active" : "")} onClick={() => setGroup("")}>
              All <span className="count">{endpoints.length}</span>
            </button>
            {Object.keys(groups)
              .sort()
              .map((g) => (
                <button key={g} className={"chip" + (activeGroup === g ? " active" : "")} onClick={() => setGroup(g)}>
                  <span className="dot" style={{ background: accentFor(g) }} />
                  {g} <span className="count">{groups[g]}</span>
                </button>
              ))}
          </div>
        )}

        <ul className="cards" ref={listRef}>
          {filtered.map((ep) => (
            <EndpointCard key={ep.id} ep={ep} onOpen={launch} onReveal={reveal} onEdit={(e) => setDialog({ type: "edit", ep: e })} />
          ))}
        </ul>

        {endpoints.length === 0 && (
          <div className="empty">
            <div className="empty-art">
              <Icon id="i-shield" />
            </div>
            <h2>{isAdmin ? "No endpoints yet" : "Nothing here yet"}</h2>
            <p>
              {isAdmin
                ? "Add an application's URL, username and password, then choose which developers or testers can use it."
                : "Your admin hasn't shared any endpoints with you yet. You can also add your own."}
            </p>
            <button className="btn primary" onClick={() => setDialog({ type: "edit", ep: null })}>
              <Icon id="i-plus" />
              Add endpoint
            </button>
          </div>
        )}
        {endpoints.length > 0 && filtered.length === 0 && <p className="muted center mt-40">No endpoints match your filters.</p>}
      </div>

      {dialog?.type === "edit" && <EndpointDialog ep={dialog.ep} defaultGroup={activeGroup} onClose={closeDialog} />}
      {dialog?.type === "reveal" && <RevealDialog data={dialog} onClose={closeDialog} />}
      {dialog?.type === "nohelper" && <NoHelperDialog ep={dialog.ep} onClose={closeDialog} />}
    </Shell>
  );
}
