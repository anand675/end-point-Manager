# Endpoint Manager (browser extension)

Keep all your application endpoints (URL), usernames and passwords in one place.
**Click an endpoint and it opens the page and fills in the username and password for you.**

Works in **Google Chrome** and **Microsoft Edge** (Manifest V3).

## Install (about 1 minute)

1. Open `chrome://extensions` (Edge: `edge://extensions`).
2. Turn on **Developer mode** (top-right in Chrome, left sidebar in Edge).
3. Click **Load unpacked** and select this folder (`end-point-manager`).
4. Click the puzzle icon in the toolbar and **pin** "Endpoint Manager".

## Use

| Action | How |
|---|---|
| **Full-page dashboard** | Click **⤢** in the popup's header. A tab opens with all your endpoints as cards, plus search, groups and add/edit. Click a card to open the endpoint and autofill it. Tip: bookmark this tab. It also opens on its own the first time you install. |
| First run | Create a **master password**. It encrypts the whole vault and **cannot be recovered**. |
| Add endpoint | ＋ Add, then fill in Name, Group (Prod/UAT/Dev…), URL, Username, Password. "Use current tab's URL" copies the open page's address. |
| **Open + autofill** | Click any endpoint in the list. A new tab opens and the login form is filled. |
| Auto login | Tick *"Click the login button automatically"* on the endpoint. |
| Fill the page you're on | Open the popup on a login page and click the green **Fill now** bar, or press **Ctrl+Shift+L**. |
| Copy | 👤 copies the username, 🔑 copies the password. |
| Search / filter | Type in the search box (press Enter to open the first result), or pick a group. |
| Lock | 🔒, or it locks itself after 15 min of no use (change this in ⚙ Settings). |

### What it can fill
- Normal HTML login forms, including React, Angular and Vue apps.
- Logins where you enter the username first and the password on the next screen (Microsoft, Okta, Google style). It clicks "Next" when auto login is on.
- Login forms inside iframes and open shadow DOM.
- **Browser login pop-ups** (HTTP Basic/Digest auth, used by routers, IIS, Jenkins behind proxies and similar). These are answered automatically when you open the endpoint from the list.
- IP addresses and ports, e.g. `https://10.0.0.5:8443`.

### SSO redirects
For safety, credentials are only filled on the **same domain** as the saved URL (any subdomain of `example.com` counts).
If your app sends you to another domain to log in (for example `login.microsoftonline.com`), add that domain to
**"Also fill on these domains"** on the endpoint.

## Security
- Vault is encrypted with **AES-256-GCM**. The key comes from your master password via **PBKDF2-SHA256, 310,000 iterations** (WebCrypto).
- Only ciphertext is written to disk (`chrome.storage.local`). The unlocked key is held only in memory (`chrome.storage.session`) and is cleared when the browser closes or the vault locks.
- Nothing is sent to any server. There is no network code at all.
- **Export backup** creates an encrypted JSON file, which you restore with the same master password. **Export CSV** is plain text, so delete it after use.

## 💾 Backups (important)
All data is stored only in this browser. **Removing the extension deletes it.**
Use ⚙ Settings → **Export encrypted backup** regularly (for example once a month) and keep the file in OneDrive or another safe place.
On a new computer, choose **Restore from a backup file** on the first screen and enter the same master password.
Updating the extension (replacing the folder's files and clicking ↻ reload) does **not** delete data.

## Import from another password manager
⚙ Settings → Import CSV. Recognised columns: `name, group, url, username, password, notes`
(Chrome/Edge/Bitwarden export headers such as `login_uri` and `login_username` also work).

## Files
| File | Purpose |
|---|---|
| `manifest.json` | Extension definition and permissions |
| `vault.js` | Encryption, storage, URL matching |
| `popup.html/.css/.js` | The UI (list, add/edit, settings) |
| `background.js` | Opens tabs, injects the autofill, answers Basic-auth pop-ups, auto-lock |

## Troubleshooting
- **Self-signed certificate warning:** click *Advanced → Proceed* once. The fill runs when the login page loads (it keeps trying for 90 seconds after you click the endpoint).
- **Didn't fill on an unusual page:** open the popup on that page and click **Fill now**, or use 👤/🔑 to copy.
- **After editing the code:** click the ↻ reload icon on the extension card in `chrome://extensions`.
