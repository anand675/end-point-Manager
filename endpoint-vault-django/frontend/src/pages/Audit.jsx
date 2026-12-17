import { useEffect, useState } from "react";
import { api } from "../api.js";
import Shell from "../components/Shell.jsx";
import { Icon, useUI } from "../components/ui.jsx";
import { ACTION_LABEL, fmtDate, timeAgo } from "../utils.js";

const actionClass = (a) => (a === "login.failed" ? " bad" : a === "endpoint.reveal" || a.startsWith("user.") ? " warn" : "");

export default function Audit() {
  const { guard } = useUI();
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState("");

  useEffect(() => {
    guard(async () => setRows((await api("GET", "/api/audit?limit=500")).audit));
  }, [guard]);

  const query = q.trim().toLowerCase();
  const shown = rows.filter((a) => !query || [a.username, a.action, ACTION_LABEL[a.action], a.target, a.ip].some((f) => (f || "").toLowerCase().includes(query)));

  return (
    <Shell title="Audit log">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Audit log</h1>
            <p>Who signed in, opened, viewed or changed what (latest 500 events).</p>
          </div>
        </div>
        <div className="toolbar mb-16">
          <div className="search">
            <Icon id="i-search" />
            <input type="search" placeholder="Filter by user, action or endpoint…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        <div className="table-card">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>User</th>
                <th>Action</th>
                <th>Endpoint / detail</th>
                <th className="hide-sm">IP</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id}>
                  <td>
                    <span>{timeAgo(a.at)}</span>
                    <span className="sub">{fmtDate(a.at)}</span>
                  </td>
                  <td>{a.username || "—"}</td>
                  <td>
                    <span className={"audit-action" + actionClass(a.action)}>{ACTION_LABEL[a.action] || a.action}</span>
                  </td>
                  <td>{a.target}</td>
                  <td className="hide-sm">
                    <span className="sub">{a.ip}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Shell>
  );
}
