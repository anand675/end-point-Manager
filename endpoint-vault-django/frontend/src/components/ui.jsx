import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ROLE_COLOR, ROLE_LABEL, avatarBg, genPassword, initials, strength } from "../utils.js";

export const Icon = ({ id, className }) => (
  <svg className={className} aria-hidden="true">
    <use href={"#" + id} />
  </svg>
);

export const Avatar = ({ seed, name, style }) => (
  <div className="avatar" style={{ background: avatarBg(seed), ...style }}>
    {initials(name)}
  </div>
);

export const RoleBadge = ({ role }) => (
  <span className="role-pill" style={{ "--accent": ROLE_COLOR[role] }}>
    {ROLE_LABEL[role] || role}
  </span>
);

export const Field = ({ label, hint, children }) => (
  <label className="field">
    <span>{label}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
);

export const Callout = ({ kind = "info", icon, children }) => (
  <div className={`callout ${kind}`}>
    <Icon id={icon} />
    {children}
  </div>
);

export function Strength({ value }) {
  const s = strength(value);
  return (
    <div className="strength">
      <div className="strength-bar">
        <i style={{ width: s.pct + "%", background: s.color }} />
      </div>
      <span className="muted">{s.label}</span>
    </div>
  );
}

export function PasswordInput({ value, onChange, meter, ...rest }) {
  const [show, setShow] = useState(false);
  return (
    <>
      <div className="input-group">
        <input type={show ? "text" : "password"} autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
        <button type="button" className="ig-btn" title="Show / hide" onClick={() => setShow((s) => !s)}>
          <Icon id="i-eye" />
        </button>
        <button type="button" className="ig-btn" title="Generate strong password" onClick={() => (onChange(genPassword()), setShow(true))}>
          <Icon id="i-dice" />
        </button>
      </div>
      {meter && <Strength value={value} />}
    </>
  );
}

export function Modal({ title, onClose, children, footer, small }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      // Escape closes only the top-most dialog
      if (e.key === "Escape" && ref.current === [...document.querySelectorAll(".modal-backdrop")].pop()) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    const t = setTimeout(() => ref.current?.querySelector("input:not([type=hidden]):not([disabled]):not([type=checkbox]), select, textarea")?.focus(), 50);
    return () => clearTimeout(t);
  }, []);
  return createPortal(
    <div className="modal-backdrop" ref={ref} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"modal" + (small ? " sm" : "")} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" title="Close" onClick={onClose}>
            <Icon id="i-x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

// ---------- toast + confirm, available everywhere via useUI() ----------
const UIContext = createContext(null);
export const useUI = () => useContext(UIContext);

export function UIProvider({ children }) {
  const [toastState, setToast] = useState(null);
  const [confirmState, setConfirm] = useState(null);
  const timer = useRef();

  const toast = useCallback((msg, isError = false) => {
    clearTimeout(timer.current);
    setToast({ msg, isError, key: Date.now() });
    timer.current = setTimeout(() => setToast(null), isError ? 4500 : 2600);
  }, []);

  const guard = useCallback(
    async (fn) => {
      try {
        return await fn();
      } catch (e) {
        toast(e.message || String(e), true);
      }
    },
    [toast]
  );

  const confirm = useCallback(
    (title, message, okLabel = "Confirm", danger = true) => new Promise((resolve) => setConfirm({ title, message, okLabel, danger, resolve })),
    []
  );
  const answer = (v) => {
    confirmState.resolve(v);
    setConfirm(null);
  };

  const copy = useCallback(
    async (text, label) => {
      await navigator.clipboard.writeText(text || "");
      toast(`${label} copied`);
    },
    [toast]
  );

  return (
    <UIContext.Provider value={{ toast, guard, confirm, copy }}>
      {children}
      {confirmState && (
        <Modal
          small
          title={confirmState.title}
          onClose={() => answer(false)}
          footer={
            <>
              <span className="spacer" />
              <button className="btn" onClick={() => answer(false)}>
                Cancel
              </button>
              <button className={"btn " + (confirmState.danger ? "danger" : "primary")} onClick={() => answer(true)} autoFocus>
                {confirmState.okLabel}
              </button>
            </>
          }
        >
          <p className="confirm-text">{confirmState.message}</p>
        </Modal>
      )}
      {toastState && (
        <div key={toastState.key} className={"toast" + (toastState.isError ? " error" : "")} role="status">
          <Icon id={toastState.isError ? "i-alert" : "i-check"} className="toast-icon" />
          <span>{toastState.msg}</span>
        </div>
      )}
    </UIContext.Provider>
  );
}

// Button that disables itself while its async action runs.
export function AsyncButton({ onClick, children, ...rest }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      {...rest}
      disabled={busy || rest.disabled}
      onClick={async (e) => {
        setBusy(true);
        try {
          await onClick(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
    </button>
  );
}
