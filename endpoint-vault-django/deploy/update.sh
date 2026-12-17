#!/usr/bin/env bash
# Run on the server after copying new code into /opt/endpoint-vault:  sudo bash deploy/update.sh
set -euo pipefail
cd /opt/endpoint-vault
set -a; source .env; set +a
backend/.venv/bin/pip install -q -r backend/requirements.txt
(cd frontend && npm ci --no-audit --no-fund && npm run build)
backend/.venv/bin/python backend/manage.py migrate --noinput
backend/.venv/bin/python backend/manage.py collectstatic --noinput -v 0
chown -R endpointvault: /opt/endpoint-vault
systemctl restart endpoint-vault
echo "Endpoint Vault updated."
