import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, setUnauthorizedHandler } from "./api.js";
import { AppProvider, useApp } from "./AppContext.jsx";
import Account from "./pages/Account.jsx";
import Audit from "./pages/Audit.jsx";
import { ForceChange, Login, Setup } from "./pages/Auth.jsx";
import Endpoints from "./pages/Endpoints.jsx";
import Users from "./pages/Users.jsx";

// Reload the endpoint list when coming back to the tab (an admin may have shared something new).
function RefreshOnFocus() {
  const { loadEndpoints } = useApp();
  const { pathname } = useLocation();
  useEffect(() => {
    let last = Date.now();
    const onFocus = () => {
      if (pathname !== "/endpoints" || document.querySelector(".modal-backdrop") || Date.now() - last < 15000) return;
      last = Date.now();
      loadEndpoints().catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [pathname, loadEndpoints]);
  return null;
}

function SignedIn() {
  const { isAdmin } = useApp();
  return (
    <>
      <RefreshOnFocus />
      <Routes>
        <Route path="/endpoints" element={<Endpoints />} />
        {isAdmin && <Route path="/users" element={<Users />} />}
        {isAdmin && <Route path="/audit" element={<Audit />} />}
        <Route path="/account" element={<Account />} />
        <Route path="*" element={<Navigate to="/endpoints" replace />} />
      </Routes>
    </>
  );
}

export default function App() {
  const [status, setStatus] = useState({ state: "loading" }); // loading | setup | ready | error
  const [me, setMe] = useState(null);

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    (async () => {
      try {
        await api("GET", "/api/csrf");
        const { needsSetup } = await api("GET", "/api/setup");
        if (needsSetup) return setStatus({ state: "setup" });
        try {
          setMe((await api("GET", "/api/me")).user);
        } catch {
          /* not signed in */
        }
        setStatus({ state: "ready" });
      } catch (e) {
        setStatus({ state: "error", message: e.message });
      }
    })();
  }, []);

  if (status.state === "loading") return null;
  if (status.state === "error")
    return (
      <div className="auth">
        <div className="auth-card">
          <h1>Can't reach the server</h1>
          <p>{status.message}</p>
        </div>
      </div>
    );
  if (status.state === "setup")
    return (
      <Setup
        onDone={(u) => {
          setMe(u);
          setStatus({ state: "ready" });
        }}
      />
    );
  if (!me) return <Login onDone={setMe} />;

  return (
    <AppProvider me={me} setMe={setMe}>
      {me.mustChange ? <ForceChangeScreen /> : <SignedIn />}
    </AppProvider>
  );
}

function ForceChangeScreen() {
  const { me, setMe, logout } = useApp();
  return <ForceChange me={me} onDone={setMe} onLogout={logout} />;
}
