# Endpoint Vault: team login manager (Django + React)

The **admin** stores application endpoints (URL, username, password) and decides which **developers** and
**testers** can use each one. Clicking **Open & sign in** opens the application and fills the login automatically.

- **Backend:** Django 5 + Django REST Framework (`backend/`)
- **Frontend:** React 19 + Vite (`frontend/`)
- **Autofill helper:** a small browser extension (`helper/`). Users download it from the app's *My account* page.

## Roles (RBAC)

| | Admin | Developer | Tester |
|---|:-:|:-:|:-:|
| See **all** endpoints, including ones other users saved | ✅ | – | – |
| See endpoints shared with their role or with them personally | ✅ | ✅ | ✅ |
| Add their own endpoints (the admin always sees them) | ✅ | ✅ | ✅ |
| Edit / delete | all | only their own | only their own |
| Share endpoints (choose who can use them) | ✅ | – | – |
| View a password | all | own + shared with **"Use + view password"** | same |
| Open & sign in (autofill) | ✅ | ✅ | ✅ |
| Users, roles, password resets, disabling accounts | ✅ | – | – |
| Audit log | ✅ | – | – |

**Access levels when sharing**
- **Use only (autofill):** people can open the app and get signed in automatically, but the app never shows them the password.
- **Use + view password:** they can also show and copy the password.

## Security
- Saved endpoint passwords are encrypted with **AES-256-GCM**. The key is `DATA_DIR/vault.key`, or the `VAULT_KEY` env variable.
- App login passwords are hashed with **scrypt** (Django).
- Login attempts are limited: 8 failures per 15 minutes per IP + username.
- Sessions use HttpOnly, SameSite=Strict cookies and last 12 hours. Django CSRF protection is on.
- The Content-Security-Policy is strict (no inline scripts).
- New users get a temporary password. The server blocks everything until they choose their own.
- Autofill uses a **one-time code**: valid 2 minutes, single use. Access is re-checked when the code is used, so revoking access works immediately.
- Sign-ins, opens, autofills, password views and every change go to the **audit log**.
- Disabling a user or resetting their password signs them out everywhere.

> ⚠ **Back up the database and `vault.key` together.** Without the key, saved passwords can't be decrypted.

## Why there's a helper
Browsers don't let one website (Endpoint Vault) type into another website's login form. So each user installs the
**Endpoint Vault Helper** once: *My account → Download helper*, then `chrome://extensions` → Developer mode → Load unpacked.
- It has no screen and stores no passwords.
- On **Open & sign in**, the app gives it a one-time code.
- It opens the application and fetches that one login from the server. It fills the form only if the page's domain matches the endpoint.

Without the helper, the endpoint still opens. Users allowed to view the password get copy buttons.

---

## Run locally (Windows)

Requires **Python 3.12+** and **Node.js 20+**.

**1. Backend (first time)**
```powershell
cd endpoint-vault-django\backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python manage.py migrate
```

**2. Frontend (first time)**
```powershell
cd endpoint-vault-django\frontend
npm install
npm run build
```

**3. Start**
```powershell
cd endpoint-vault-django\backend
.\.venv\Scripts\python manage.py runserver
```
Open **http://localhost:8000**. The first visit asks you to create the **admin** account.
Data is kept in `backend\data\` (database, `vault.key`, Django secret key).

**Working on the React code?** Keep Django running and also start `npm run dev` in `frontend`.
Then open **http://localhost:5173**: changes reload instantly, and API calls are forwarded to Django.

---

## Deploy to your domain (Ubuntu 24.04 on AWS EC2 / Lightsail)

The examples use `vault.yourdomain.com`. Replace it with your domain everywhere.

1. **Server.** Create an Ubuntu 24.04 instance (2 GB RAM is plenty) with a static IP. Open ports **22, 80 and 443**.
2. **DNS.** At your domain provider, add an **A record**: `vault` pointing to the server's IP.
3. **Packages:**
   ```bash
   sudo apt update && sudo apt -y install python3-venv python3-pip nginx certbot python3-certbot-nginx
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt -y install nodejs
   ```
4. **Copy the project** to `/opt/endpoint-vault`, for example with WinSCP or `scp -r endpoint-vault-django ubuntu@SERVER:/tmp/` then `sudo mv /tmp/endpoint-vault-django /opt/endpoint-vault`. Then:
   ```bash
   sudo useradd --system --home /opt/endpoint-vault endpointvault
   sudo mkdir -p /var/lib/endpoint-vault && sudo chown endpointvault: /var/lib/endpoint-vault && sudo chmod 700 /var/lib/endpoint-vault
   cd /opt/endpoint-vault
   sudo cp deploy/env.example .env && sudo nano .env     # set your domain + a new DJANGO_SECRET_KEY
   sudo chmod 600 .env
   sudo python3 -m venv backend/.venv
   ```
5. **Build and set up:**
   ```bash
   sudo bash deploy/update.sh     # installs packages, builds React, migrates the DB, starts the service
   ```
   The first run fails at `systemctl restart` because the service doesn't exist yet. Do step 6, then run `update.sh` again.
6. **Service + nginx + HTTPS:**
   ```bash
   sudo cp deploy/endpoint-vault.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now endpoint-vault
   sudo sed "s/vault.yourdomain.com/YOUR.DOMAIN/" deploy/nginx-endpoint-vault.conf | sudo tee /etc/nginx/sites-available/endpoint-vault
   sudo ln -s /etc/nginx/sites-available/endpoint-vault /etc/nginx/sites-enabled/ && sudo rm -f /etc/nginx/sites-enabled/default
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d YOUR.DOMAIN --redirect
   ```
7. Open **https://YOUR.DOMAIN** and create the admin account.
8. **Backups:** snapshot the instance, or copy `/var/lib/endpoint-vault` (db.sqlite3 + vault.key) somewhere safe every night, such as S3.
9. **Updates later:** copy the new code over `/opt/endpoint-vault` (keep `.env`), then run `sudo bash deploy/update.sh`.

Useful commands: `sudo systemctl status endpoint-vault`, `sudo journalctl -u endpoint-vault -f`.

**PostgreSQL (optional):** install it, create a database and user, then set the `POSTGRES_*` values in `.env`.
SQLite is fine for a team of up to about 50 people.

**Django admin:** `/django-admin/` is a backup tool for vault admins: browse users, endpoints and the audit log. Passwords are never shown there.

## Settings (environment variables)

| Variable | Default (local) | Production |
|---|---|---|
| `DJANGO_DEBUG` | `1` | `0` |
| `DJANGO_SECRET_KEY` | auto file in DATA_DIR | long random value |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1` | `vault.yourdomain.com` |
| `CSRF_TRUSTED_ORIGINS` | `http://localhost:5173` | `https://vault.yourdomain.com` |
| `DATA_DIR` | `backend/data` | `/var/lib/endpoint-vault` |
| `VAULT_KEY` | auto file `vault.key` | optional, 64 hex chars |
| `POSTGRES_DB` … | (SQLite) | optional |

## Project layout
```
backend/
  config/settings.py, urls.py     Django project
  vault/models.py                 User (role), Endpoint, Access, LaunchToken, AuditLog
  vault/rbac.py                   who-can-see-what rules
  vault/views.py                  REST API
  vault/crypto.py                 AES-256-GCM
frontend/
  src/pages/                      Endpoints, EndpointDialog, Users, Audit, Account, Auth
  src/components/                 Shell (sidebar), UI kit (modal, toast, inputs)
  public/downloads/               endpoint-vault-helper.zip
helper/                           autofill helper source (Chrome/Edge extension)
deploy/                           systemd service, nginx config, .env example, update script
```
