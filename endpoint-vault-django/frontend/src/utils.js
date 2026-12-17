export const ROLE_LABEL = { admin: "Admin", developer: "Developer", tester: "Tester" };
export const ROLE_COLOR = { admin: "#7c3aed", developer: "#2563eb", tester: "#0d9488" };
export const ROLE_HELP = {
  admin: "Full access: all endpoints, users and the audit log.",
  developer: "Sees endpoints shared with Developers or with them, and the ones they add.",
  tester: "Sees endpoints shared with Testers or with them, and the ones they add.",
};

export const ts = (v) => (v ? new Date(v).getTime() : 0);
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);

export const avatarBg = (s) => {
  const h = hash(s) % 360;
  return `linear-gradient(135deg, hsl(${h} 70% 52%), hsl(${(h + 35) % 360} 70% 42%))`;
};

export function accentFor(group) {
  if (!group) return "";
  if (/prod|live/i.test(group)) return "#e11d48";
  if (/uat|stag|pre|qa/i.test(group)) return "#d97706";
  if (/dev|test|sandbox|local/i.test(group)) return "#16a34a";
  return `hsl(${hash(group) % 360} 60% 48%)`;
}

export function initials(name) {
  const w = String(name || "?").replace(/[^\p{L}\p{N} ]+/gu, " ").trim().split(/\s+/);
  return ((w.length > 1 ? w[0][0] + w[1][0] : (w[0] || "?").slice(0, 2)) || "?").toUpperCase();
}

export const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

export function timeAgo(value) {
  const t = ts(value);
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

export const fmtDate = (v) => (v ? new Date(v).toLocaleString() : "—");

export function genPassword(len = 18) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+?";
  return Array.from(crypto.getRandomValues(new Uint32Array(len)), (n) => chars[n % chars.length]).join("");
}

export function strength(pw) {
  if (!pw) return { pct: 0, label: "", color: "transparent" };
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (pw.length >= 16) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  const [label, color] = s <= 2 ? ["Weak", "#dc2626"] : s <= 4 ? ["Fair", "#d97706"] : s <= 5 ? ["Good", "#65a30d"] : ["Strong", "#16a34a"];
  return { pct: (s / 6) * 100, label, color };
}

export const ACTION_LABEL = {
  setup: "Created first admin",
  login: "Signed in",
  "login.failed": "Failed sign-in",
  logout: "Signed out",
  "password.change": "Changed own password",
  "endpoint.create": "Added endpoint",
  "endpoint.update": "Edited endpoint",
  "endpoint.delete": "Deleted endpoint",
  "endpoint.access": "Changed access",
  "endpoint.reveal": "Viewed password",
  "endpoint.open": "Opened endpoint",
  "endpoint.autofill": "Auto-filled login",
  "user.create": "Created user",
  "user.update": "Updated user",
  "user.reset_password": "Reset user password",
  "user.delete": "Deleted user",
};
