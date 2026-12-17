# Endpoint Vault – team login manager (web application)

A web application where the **admin** stores application endpoints (URL + username + password) and decides which
**developers** and **testers** can use each one. Clicking **Open & sign in** opens the application and fills the
username and password automatically.

## Roles (RBAC)

| | Admin | Developer | Tester |
|---|:-:|:-:|:-:|
| See **all** endpoints, including ones other users saved | ✅ | – | – |
| See endpoints shared with them (with their role or with them personally) | ✅ | ✅ | ✅ |
| Add their own endpoints (the admin can always see them) | ✅ | ✅ | ✅ |
| Edit / delete | all | only their own | only their own |
| Share an endpoint (choose who can use it) | ✅ | – | – |
| View a password | all | own + endpoints shared with **"Use + view password"** | same |
| Open & sign in (autofill) | ✅ | ✅ | ✅ |
| Manage users and roles, reset passwords, disable accounts | ✅ | – | – |
| Audit log (sign-ins, opens, autofills, password views, changes) | ✅ | – | – |

**Access levels when sharing**
- **Use only (autofill)**: the person can open the app and be signed in automatically, but the app never shows them the password.
- **Use + view password**: they can also show and copy the password.

Share with **All developers**, **All testers**, or individual people.

## Security
- Saved passwords are encrypted in the database with **AES-256-GCM**. The key is `data/vault.key`, or the `VAULT_KEY` env variable.
- App login passwords are hashed with **scrypt**. Login attempts are rate-limited.
- Sessions use HttpOnly, SameSite=Strict cookies and expire after 12 hours. Cross-site requests are blocked.
- New users get a temporary password and must choose their own at first sign-in.
- Autofill uses a **one-time code** that is valid for 2 minutes and single use. Access is re-checked when the code is used, so revoking access works immediately.
- Every sign-in, open, autofill and password view is written to the audit log.

> ⚠ Back up `data/vault.db` **and** `data/vault.key` together. Without the key, saved passwords can't be decrypted.

## About autofill (why there's a small helper)
Browsers don't allow one website (Endpoint Vault) to type into another website's login form; this is a browser security rule.
So each user installs the **Endpoint Vault Helper** once (My account → Download helper).
- It has **no screen and stores no passwords**.
- When you click **Open & sign in**, the web app gives it a one-time code.
- It opens the application and asks the server for that one login. It fills the form only if the page's domain matches the endpoint.
- It handles normal login forms, React/Angular apps, "Sign in" pop-up dialogs, two-step username → password pages, and browser Basic-auth pop-ups.

Without the helper the endpoint still opens, and users who are allowed to view the password get copy buttons.

---

## Run it

Requires **Node.js 22.13 or newer**. No `npm install` needed: there are no packages.

```powershell
cd endpoint-vault-web
npm start
```
Open http://localhost:8080. The first visit asks you to create the **admin** account.

Options (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | Port to listen on |
| `HOST` | 0.0.0.0 | Address to listen on |
| `DATA_DIR` | ./data | Database + key folder |
| `VAULT_KEY` | (file) | 64 hex chars, instead of `data/vault.key` |
| `COOKIE_SECURE` | auto | Set `1` to force Secure cookies |

## Deploy on AWS (EC2 / Lightsail, Ubuntu)
1. Create an Ubuntu 24.04 instance (Lightsail $5 plan is enough) with a static IP. Open ports 22, 80 and 443.
2. Point a domain at it, e.g. `vault.yourcompany.com`.
3. Install Node 22, nginx and certbot:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt -y install nodejs nginx certbot python3-certbot-nginx
   ```
4. Copy the `endpoint-vault-web` folder to `/opt/endpoint-vault` and create a service user:
   ```bash
   sudo useradd --system --home /opt/endpoint-vault endpointvault
   sudo mkdir -p /var/lib/endpoint-vault && sudo chown endpointvault: /var/lib/endpoint-vault && sudo chmod 700 /var/lib/endpoint-vault
   ```
5. Create `/etc/systemd/system/endpoint-vault.service`:
   ```ini
   [Unit]
   Description=Endpoint Vault
   After=network.target
   [Service]
   User=endpointvault
   WorkingDirectory=/opt/endpoint-vault
   ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/server.js
   Environment=PORT=8080
   Environment=HOST=127.0.0.1
   Environment=DATA_DIR=/var/lib/endpoint-vault
   Restart=always
   [Install]
   WantedBy=multi-user.target
   ```
   Then run `sudo systemctl daemon-reload && sudo systemctl enable --now endpoint-vault`.
6. nginx at `/etc/nginx/sites-available/endpoint-vault`:
   ```nginx
   server {
     listen 80;
     server_name vault.yourcompany.com;
     location / {
       proxy_pass http://127.0.0.1:8080;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
     }
   }
   ```
   Then enable it and add HTTPS:
   ```bash
   sudo ln -s /etc/nginx/sites-available/endpoint-vault /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d vault.yourcompany.com --redirect
   ```
7. Open `https://vault.yourcompany.com` and create the admin account.
8. Back up `/var/lib/endpoint-vault` (snapshots, or a nightly copy to S3).

## Project layout
```
endpoint-vault-web/
  server/server.js     API, RBAC, sessions, static files
  server/db.js         SQLite schema, AES-256-GCM, scrypt
  public/              Web UI (index.html, app.js, app.css)
  public/downloads/    endpoint-vault-helper.zip (served to users)
  helper/              Autofill helper source
```
