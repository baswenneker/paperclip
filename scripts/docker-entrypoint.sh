#!/bin/sh
set -e

# Capture runtime UID/GID from environment variables, defaulting to 1000
PUID=${USER_UID:-1000}
PGID=${USER_GID:-1000}

# Adjust the node user's UID/GID if they differ from the runtime request
# and fix volume ownership only when a remap is needed
changed=0

if [ "$(id -u node)" -ne "$PUID" ]; then
    echo "Updating node UID to $PUID"
    usermod -o -u "$PUID" node
    changed=1
fi

if [ "$(id -g node)" -ne "$PGID" ]; then
    echo "Updating node GID to $PGID"
    groupmod -o -g "$PGID" node
    usermod -g "$PGID" node
    changed=1
fi

if [ "$changed" = "1" ]; then
    chown -R node:node /paperclip
fi

# Pi reads ~/.pi/agent/models.json on startup. node's HOME is /paperclip,
# which is a volume mount — so we have to write this AFTER the volume is
# attached (the Dockerfile's COPY would be wiped). Idempotent: only overwrites
# if missing or different.
PI_MODELS=/paperclip/.pi/agent/models.json
mkdir -p "$(dirname "$PI_MODELS")"
cat > "$PI_MODELS" <<'JSON'
{
  "providers": {
    "artific": {
      "baseUrl": "http://pi-artific-proxy:8080/v1",
      "api": "openai-completions",
      "apiKey": "PI_ARTIFIC_KEY",
      "compat": {
        "supportsDeveloperRole": false,
        "supportsReasoningEffort": false
      },
      "models": [
        { "id": "artific/sonnet", "name": "Claude Sonnet 4.6 (via Artific)", "contextWindow": 200000, "maxTokens": 8192 },
        { "id": "artific/haiku",  "name": "Claude Haiku 4.5 (via Artific)",  "contextWindow": 200000, "maxTokens": 8192 },
        { "id": "artific/opus",   "name": "Claude Opus 4.6 (via Artific)",   "contextWindow": 200000, "maxTokens": 8192 }
      ]
    }
  }
}
JSON
chown -R node:node /paperclip/.pi

exec gosu node "$@"
