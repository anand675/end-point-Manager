# Endpoint Manager – Sync server (AWS)

The server keeps an **encrypted copy** of each person's vault, so nothing is lost if the extension is removed or a computer is replaced.

- The server **never** receives the master password or any saved password. It stores only the encrypted vault blob and an scrypt hash of a separate login hash.
- If someone copies the server's disk, they still can't read the passwords without each user's master password.
- No npm packages. Plain Node.js 18 or newer, with a single file `server.js`.
- Data lives in one file, `DATA_DIR/db.json`.

## API (for reference)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | health check |
| POST | `/api/register` | create an account (needs `INVITE_CODE`) |
| POST | `/api/login` | sign in, returns token and vault |
| GET / PUT | `/api/vault` | download / upload the encrypted vault (version-checked) |
| POST | `/api/change-auth` | after a master password change |
| POST | `/api/logout` | sign out this computer |

---

## Deploy on AWS (EC2 or Lightsail, Ubuntu): about 20 minutes

### 1. Create the server
- **Lightsail** (simplest, about $5/month): create an instance, Linux/Ubuntu 24.04, smallest plan. Attach a **static IP**.
- or **EC2**: launch Ubuntu 24.04, t3.micro or t4g.micro, attach an **Elastic IP**.
- Firewall / Security Group: allow **22** (SSH, only from your office IP if possible), **80** and **443**. Do **not** open 8787.

### 2. Point a domain at it
Create a DNS **A record**, e.g. `vault.yourcompany.com` → your static/Elastic IP (Route 53 or your DNS provider).
HTTPS is required, because the extension sends the login hash and encrypted vault over the network.

### 3. Install Node, nginx and certbot (SSH into the server)
```bash
sudo apt update && sudo apt -y upgrade
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt -y install nodejs nginx certbot python3-certbot-nginx
```

### 4. Copy the server files
From your Windows PC (PowerShell), in the `end-point-manager` folder:
```powershell
scp -i C:\path\to\your-key.pem -r server ubuntu@vault.yourcompany.com:/tmp/
```
Then on the server:
```bash
sudo useradd --system --no-create-home endpointmgr
sudo mkdir -p /opt/endpoint-manager /var/lib/endpoint-manager
sudo mv /tmp/server /opt/endpoint-manager/
sudo chown -R endpointmgr: /var/lib/endpoint-manager
sudo chmod 700 /var/lib/endpoint-manager
```

### 5. Run it as a service
```bash
sudo cp /opt/endpoint-manager/server/endpoint-manager.service /etc/systemd/system/
sudo nano /etc/systemd/system/endpoint-manager.service   # set INVITE_CODE to a long random value
sudo systemctl daemon-reload
sudo systemctl enable --now endpoint-manager
sudo systemctl status endpoint-manager                    # should say "active (running)"
curl http://127.0.0.1:8787/api/health                    # {"ok":true}
```
Generate a good invite code with `openssl rand -hex 16`.

### 6. HTTPS with nginx
```bash
sudo cp /opt/endpoint-manager/server/nginx-site.conf /etc/nginx/sites-available/endpoint-manager
sudo sed -i 's/vault.example.com/vault.yourcompany.com/' /etc/nginx/sites-available/endpoint-manager
sudo ln -s /etc/nginx/sites-available/endpoint-manager /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d vault.yourcompany.com --redirect -m you@yourcompany.com --agree-tos
```
Check it from your PC in a browser at `https://vault.yourcompany.com/api/health`. It should show `{"ok":true}`.

### 7. Back up the data file (recommended)
`/var/lib/endpoint-manager/db.json` is everything. It's encrypted, so it's safe to copy. Pick either option:
- Lightsail/EC2 **automatic snapshots**, or
- a nightly copy to S3, which needs the AWS CLI and an IAM role with write access to one bucket:
  ```bash
  echo '0 2 * * * root aws s3 cp /var/lib/endpoint-manager/db.json s3://YOUR-BUCKET/endpoint-manager/db-$(date +\%F).json' | sudo tee /etc/cron.d/endpoint-manager-backup
  ```

### Updating the server later
Copy the new `server.js` to `/opt/endpoint-manager/server/`, then run `sudo systemctl restart endpoint-manager`.

---

## Using it from the extension

**First computer (yours):** open Endpoint Manager → ⚙ Settings → **Cloud sync**. Fill in:
- Server URL: `https://vault.yourcompany.com`
- Username, e.g. `manager`
- Your master password
- Invite code

Then click **Create account**. Your entries upload right away.

**Each officer:** they create *their own* account the same way, with their own username and master password, so each has a separate vault.

**After reinstalling / on a new computer:** on the first screen, use **☁ Restore from sync server** and enter the server URL, username and master password. Everything comes back.

Sync runs on every change, every 5 minutes, and whenever you open the popup or dashboard. Edits made on two computers are merged, and the newest change to each entry wins.

> ⚠ The master password still can't be recovered, not even by the server admin. If it's forgotten, that vault is lost.

## Run locally (for testing)
```powershell
cd server
$env:INVITE_CODE="test123"; $env:PORT="8787"; node server.js
```
Then use `http://localhost:8787` as the Server URL.
