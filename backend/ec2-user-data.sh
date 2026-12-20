#!/bin/bash
set -euo pipefail

dnf update -y
dnf install -y python3 python3-pip git

mkdir -p /opt/sky-dive
cd /opt/sky-dive

if [ ! -d app-repo ]; then
  git clone --depth 1 https://github.com/sushanth-web/SkyDive-Agent-But-For-Mobile.git app-repo
else
  cd app-repo
  git pull --ff-only
  cd ..
fi

python3 -m venv app-repo/backend/.venv
app-repo/backend/.venv/bin/pip install --upgrade pip
app-repo/backend/.venv/bin/pip install -r app-repo/backend/requirements.txt
app-repo/backend/.venv/bin/pip install awscli

AWS_DEFAULT_REGION=ap-south-1 app-repo/backend/.venv/bin/aws secretsmanager get-secret-value \
  --secret-id skyDive/voice-assistant/backend \
  --query SecretString \
  --output text |
  python3 -c "import json,sys; s=json.load(sys.stdin); open('/opt/sky-dive/app-repo/backend/.env','w').write('GROQ_API_KEY='+s.get('GROQ_API_KEY','')+'\\nAPP_TOKEN='+s.get('APP_TOKEN','change-me')+'\\nMODEL='+s.get('MODEL','openai/gpt-oss-20b')+'\\nTZ_NAME='+s.get('TZ_NAME','Asia/Kolkata')+'\\n')"

cat >/etc/systemd/system/sky-dive-voice.service <<'EOF'
[Unit]
Description=SkyDive Voice Assistant Backend
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/sky-dive/app-repo/backend
Environment=PYTHONUNBUFFERED=1
ExecStart=/opt/sky-dive/app-repo/backend/.venv/bin/uvicorn server:app --host 0.0.0.0 --port 80
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now sky-dive-voice.service
