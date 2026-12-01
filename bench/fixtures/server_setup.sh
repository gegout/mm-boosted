#!/usr/bin/env bash
# Runs INSIDE a fresh Ubuntu 24.04 LXD container: installs PostgreSQL and Mattermost Team
# Edition and starts it on :8065. Idempotent. Usage: server_setup.sh <mattermost-version>
set -euo pipefail
VER="${1:-12.1.1}"
export DEBIAN_FRONTEND=noninteractive
if [ ! -x /opt/mattermost/bin/mattermost ]; then
  apt-get update -qq && apt-get install -y -qq postgresql curl jq python3 >/dev/null
  DBPW=$(head -c 18 /dev/urandom | base64 | tr -dc A-Za-z0-9)
  sudo -u postgres psql -qc "CREATE USER mmuser WITH PASSWORD '$DBPW';" -c "CREATE DATABASE mattermost OWNER mmuser;"
  cd /opt && curl -fsSL "https://releases.mattermost.com/$VER/mattermost-team-$VER-linux-amd64.tar.gz" | tar xz
  useradd --system --user-group mattermost
  mkdir -p /opt/mattermost/data && chown -R mattermost:mattermost /opt/mattermost
  IP=$(hostname -I | awk '{print $1}')
  cat > /etc/systemd/system/mattermost.service <<UNIT
[Unit]
After=postgresql.service
Requires=postgresql.service
[Service]
User=mattermost
WorkingDirectory=/opt/mattermost
Environment=MM_SQLSETTINGS_DRIVERNAME=postgres
Environment=MM_SQLSETTINGS_DATASOURCE=postgres://mmuser:$DBPW@localhost:5432/mattermost?sslmode=disable
Environment=MM_SERVICESETTINGS_SITEURL=http://$IP:8065
Environment=MM_SERVICESETTINGS_ENABLELOCALMODE=true
Environment=MM_TEAMSETTINGS_ENABLEOPENSERVER=false
Environment=MM_LOGSETTINGS_ENABLEDIAGNOSTICS=false
Environment=MM_SERVICESETTINGS_ENABLESECURITYFIXALERT=false
ExecStart=/opt/mattermost/bin/mattermost
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload && systemctl enable -q --now mattermost
fi
for i in $(seq 1 90); do curl -fs localhost:8065/api/v4/system/ping >/dev/null && break; sleep 2; done
curl -fs localhost:8065/api/v4/system/ping | jq -c '{status}'
