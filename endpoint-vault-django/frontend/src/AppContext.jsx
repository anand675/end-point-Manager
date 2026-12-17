import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "./api.js";
import { useUI } from "./components/ui.jsx";

const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

// ---------- autofill helper (browser extension) detection ----------
function useHelper(toast) {
  const [helper, setHelper] = useState(() => document.documentElement.getAttribute("data-ev-helper"));
  useEffect(() => {
    const onMsg = (e) => {
      if (e.source !== window || e.data?.source !== "ev-helper") return;
      if (e.data.type === "ready") setHelper(e.data.version || "1");
      if (e.data.type === "error") toast(e.data.message, true);
    };
    window.addEventListener("message", onMsg);
    // The helper may have announced itself before React mounted.
    const t = setTimeout(() => setHelper((h) => h || document.documentElement.getAttribute("data-ev-helper")), 800);
    return () => (window.removeEventListener("message", onMsg), clearTimeout(t));
  }, [toast]);
  return helper;
}

export function AppProvider({ me, setMe, children }) {
  const { toast } = useUI();
  const [endpoints, setEndpoints] = useState([]);
  const [users, setUsers] = useState([]);
  const helper = useHelper(toast);
  const isAdmin = me?.role === "admin";

  const loadEndpoints = useCallback(async () => setEndpoints((await api("GET", "/api/endpoints")).endpoints), []);
  const loadUsers = useCallback(async () => {
    if (isAdmin) setUsers((await api("GET", "/api/users")).users);
  }, [isAdmin]);

  const logout = useCallback(async () => {
    await api("POST", "/api/logout").catch(() => {});
    setMe(null);
  }, [setMe]);

  return (
    <AppContext.Provider value={{ me, setMe, isAdmin, endpoints, setEndpoints, users, loadEndpoints, loadUsers, helper, logout }}>
      {children}
    </AppContext.Provider>
  );
}
