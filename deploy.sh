#!/usr/bin/env bash
# deploy.sh — pull, install and restart the Express API
# Usage: bash deploy.sh [--clean]
#   --clean   wipe node_modules before installing (use when deps are broken)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

CLEAN=false
for arg in "$@"; do
    [[ "$arg" == "--clean" ]] && CLEAN=true
done

log()  { echo -e "\n\033[1;34m[deploy]\033[0m $*"; }
ok()   { echo -e "\033[1;32m  ✔\033[0m  $*"; }
warn() { echo -e "\033[1;33m  !\033[0m  $*"; }
die()  { echo -e "\033[1;31m  ✖\033[0m  $*" >&2; exit 1; }

# ── 1. Pull latest code ───────────────────────────────────────────────────────
log "Pulling latest code..."
git fetch origin
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse "@{u}" 2>/dev/null || echo "")

if [[ -z "$REMOTE" ]]; then
    warn "No upstream branch set — skipping pull."
elif [[ "$LOCAL" == "$REMOTE" ]]; then
    ok "Already up to date ($LOCAL)."
else
    git pull --ff-only || die "git pull failed. Resolve conflicts manually then re-run."
    ok "Pulled to $(git rev-parse --short HEAD)."
fi

# ── 2. Env file check ─────────────────────────────────────────────────────────
log "Checking .env..."
if [[ ! -f ".env" ]]; then
    if [[ -f ".env.example" ]]; then
        cp .env.example .env
        warn ".env was missing — copied from .env.example. Fill in real values before continuing."
        exit 1
    else
        die ".env not found and no .env.example to copy from."
    fi
fi

# Warn on common missing vars
for VAR in MONGODB_URI JWT_SECRET PORT; do
    if ! grep -qE "^${VAR}=.+" .env 2>/dev/null; then
        warn "${VAR} is not set in .env."
    fi
done
ok ".env present."

# ── 3. Clean node_modules if requested or broken ─────────────────────────────
MODULE_OK=true
node -e "require('./node_modules/express')" 2>/dev/null || MODULE_OK=false

if [[ "$CLEAN" == true ]]; then
    log "Clean flag set — removing node_modules..."
    rm -rf node_modules
    MODULE_OK=false
    ok "Removed node_modules."
elif [[ "$MODULE_OK" == false ]]; then
    warn "node_modules appears broken — removing automatically."
    rm -rf node_modules
fi

# ── 4. Install dependencies (skip if nothing changed) ─────────────────────────
HASH_FILE=".last_install_hash"
PKG_HASH=$(cat package.json package-lock.json 2>/dev/null | shasum | cut -d' ' -f1)
LAST_HASH=$(cat "$HASH_FILE" 2>/dev/null || echo "")

install_deps() {
    if ! npm ci --prefer-offline 2>/dev/null && ! npm ci; then
        echo -e "\033[1;31m── npm install error output ────────────────────────────\033[0m" >&2
        npm ci 2>&1 >&2 || true
        echo -e "\033[1;31m────────────────────────────────────────────────────────\033[0m" >&2
        die "npm install failed. See errors above."
    fi
    echo "$PKG_HASH" > "$HASH_FILE"
}

if [[ "$MODULE_OK" == false ]]; then
    log "Installing dependencies..."
    install_deps
    ok "Dependencies installed."
elif [[ "$PKG_HASH" != "$LAST_HASH" ]]; then
    log "package.json changed — installing dependencies..."
    install_deps
    ok "Dependencies installed."
else
    ok "Dependencies up to date — skipping install."
fi

# ── 5. Restart the process ───────────────────────────────────────────────────
log "Restarting API..."

if command -v pm2 &>/dev/null; then
    # Detect the existing process by its working directory — works regardless of what it was named.
    DETECTED=$(node -e "
        try {
            const procs = JSON.parse(require('child_process').execSync('pm2 jlist').toString());
            const p = procs.find(p => p.pm2_env && p.pm2_env.pm_cwd === process.argv[1]);
            process.stdout.write(p ? p.name : '');
        } catch(e) { process.stdout.write(''); }
    " "$SCRIPT_DIR" 2>/dev/null)

    if [[ -n "$DETECTED" ]]; then
        pm2 restart "$DETECTED" --update-env
        ok "Restarted existing pm2 process '$DETECTED'."
    else
        FALLBACK="taskpilot-api"
        pm2 start server.js --name "$FALLBACK"
        pm2 save
        ok "Started new pm2 process '$FALLBACK'."
    fi
else
    warn "pm2 not found. Run manually: node server.js"
    warn "Install pm2 for zero-downtime restarts: npm i -g pm2"
fi

log "API deploy done."
