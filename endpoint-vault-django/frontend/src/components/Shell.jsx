import { useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { useApp } from "../AppContext.jsx";
import { Avatar, Icon, RoleBadge } from "./ui.jsx";

function NavItem({ to, icon, label, count }) {
  return (
    <NavLink to={to} className={({ isActive }) => (isActive ? "active" : "")}>
      <Icon id={icon} />
      {label}
      {count ? <span className="count">{count}</span> : null}
    </NavLink>
  );
}

export default function Shell({ title, children }) {
  const { me, isAdmin, endpoints, users, helper, logout } = useApp();
  const [navOpen, setNavOpen] = useState(false);
  return (
    <div className={"shell" + (navOpen ? " nav-open" : "")}>
      <aside className="sidebar" onClick={(e) => e.target.closest("a") && setNavOpen(false)}>
        <div className="brand">
          <div className="logo">
            <Icon id="i-shield" />
          </div>
          <div>
            <div className="brand-name">Endpoint Vault</div>
            <div className="brand-sub">Team login manager</div>
          </div>
        </div>
        <nav className="nav">
          <NavItem to="/endpoints" icon="i-grid" label="Endpoints" count={endpoints.length} />
          {isAdmin && (
            <>
              <div className="nav-label">Administration</div>
              <NavItem to="/users" icon="i-users" label="Users & roles" count={users.length} />
              <NavItem to="/audit" icon="i-list" label="Audit log" />
            </>
          )}
          <div className="nav-label">Account</div>
          <NavItem to="/account" icon="i-user" label="My account" />
        </nav>
        <div className="sidebar-foot">
          <div className="me">
            <Avatar seed={me.username} name={me.name} style={{ width: 36, height: 36, borderRadius: "50%", fontSize: 12 }} />
            <div className="who">
              <b>{me.name}</b>
              <RoleBadge role={me.role} />
            </div>
            <button className="icon-btn" title="Sign out" onClick={logout}>
              <Icon id="i-logout" />
            </button>
          </div>
          <div className={"helper-status" + (helper ? " on" : "")}>
            <span className="dot" />
            {helper ? "Autofill helper connected" : "Autofill helper not installed"}
            {!helper && <Link to="/account">Install</Link>}
          </div>
        </div>
      </aside>
      <main className="main">
        <div className="mobile-top">
          <button className="icon-btn" onClick={() => setNavOpen((o) => !o)}>
            <Icon id="i-menu" />
          </button>
          <b>{title}</b>
        </div>
        {children}
      </main>
    </div>
  );
}
