# Host setup & configuration

Everything a **new host** needs to install from GitHub and tweak (ports, folders, site-ops, data).  
Product overview and everyday table use stay in [README.md](README.md). Contributor status stays in [DEVELOPMENT.md](DEVELOPMENT.md).

---

## Quick start (Docker — recommended)

Requirements: **Docker** + **Compose v2**, **Git**.

```bash
git clone https://github.com/emathias91/beer-club-dnd-tracker.git
cd beer-club-dnd-tracker

# Folders Compose / the app expect
mkdir -p maps data-local

# Site-ops phrase (required for Docker bind-mount — create before first up)
cp config/site.example.json config/site.json
# Edit config/site.json → set adminPhrase (and ideally adminPath)

# Optional: change the published host port (default 8080)
# echo 'HOST_PORT=8082' > .env

docker compose up -d --build
curl -s http://127.0.0.1:${HOST_PORT:-8080}/api/health
```

Open:

| What | URL |
|------|-----|
| Game Board | `http://localhost:<HOST_PORT>/` (default **8080**) |
| Site-ops (hidden; no in-app link) | `http://localhost:<HOST_PORT>/<adminPath>` (default path **site-ops**) |

Stop / remove this stack (won’t return on reboot until you `up` again):

```bash
docker compose down
```

---

## Folders to create / know about

| Path | Create? | Purpose |
|------|---------|---------|
| `maps/` | Yes (`mkdir -p maps`) | Optional host map images (bind-mounted read-only). Copyrighted maps are **not** in git. |
| `data-local/` | Yes for Docker default compose | Live board, games, uploads, backups, feedback. Bind-mounted → container `/app/data`. |
| `config/site.json` | Yes (copy from example) | Site-ops path + phrase. **Gitignored.** Required by Compose mount. |
| `.env` | Optional | Compose variables such as `HOST_PORT`. **Gitignored.** |

### What ends up under `data-local/` (runtime)

| Item | Notes |
|------|--------|
| `board.json` | Game list / board registry |
| `games/<id>/` | Per-table campaign store, seats, backups, DM notes |
| `maps/` | Maps uploaded in-app (also writable under DATA_DIR) |
| `feedback.json` | Playtest feedback inbox |
| `site-config.json` | Optional alternate site-ops config (see below) |

Do **not** commit `data-local/` — it can hold campaign and PIN material.

---

## Ports

### Docker (what you type in the browser)

Compose publishes:

```text
${HOST_PORT:-8080}  →  container 8080
```

**Change the host port** with a `.env` file next to `docker-compose.yml`:

```bash
echo 'HOST_PORT=8082' > .env
docker compose up -d
```

Or one-shot: `HOST_PORT=8082 docker compose up -d`.

Inside the container the Node process still listens on **8080** (`PORT` in compose). Leave that alone unless you also change the right-hand side of the ports mapping and the healthcheck.

### Native Node (no Docker)

```bash
export DATA_DIR="$(pwd)/data-local"
export PORT=8080          # listen port
node server.js
# or: npm run start:local
```

---

## Environment variables

| Variable | Used by | Meaning |
|----------|---------|---------|
| `HOST_PORT` | Compose only | Host port published to your LAN/browser (default `8080`). |
| `PORT` | Node / Compose | Listen port **inside** the process (Compose sets `8080`). |
| `DATA_DIR` | Node | Root for board + games + feedback (Compose: `/app/data` → `./data-local`). |
| `SITE_ADMIN_PHRASE` | Node | Overrides `adminPhrase` from config files. |
| `SITE_ADMIN_PATH` | Node | Overrides `adminPath` (URL segment, no leading slash). |
| `SITE_CONFIG_PATH` | Node | Absolute path to a site-config JSON file (checked first). |

Compose also documents optional `SITE_ADMIN_*` under `environment:` in `docker-compose.yml` if you prefer not to use a file.

---

## Site-ops (feedback admin)

Hidden host console for reading/clearing playtest feedback and listing games. **No link in the UI.**

### Config files (first match wins)

1. `SITE_CONFIG_PATH` (if set)  
2. `DATA_DIR/site-config.json` (e.g. `data-local/site-config.json`)  
3. `config/site.json`  

Then env overrides: `SITE_ADMIN_PATH`, `SITE_ADMIN_PHRASE`.

### `config/site.json` shape

Copy from `config/site.example.json`:

```json
{
  "adminPath": "site-ops",
  "adminPhrase": "change-me-before-playtest",
  "feedback": {
    "maxLength": 800,
    "maxPerHourPerIp": 10,
    "maxStored": 500
  }
}
```

| Field | Meaning |
|-------|---------|
| `adminPath` | URL path only (e.g. `site-ops` → `/site-ops`). Change it so it isn’t guessable. |
| `adminPhrase` | Unlock passphrase (min practical length 4; set something real before playtest). |
| `feedback.maxLength` | Max characters after cleanup (clamped server-side). |
| `feedback.maxPerHourPerIp` | Rate limit per client IP hash. |
| `feedback.maxStored` | Cap on stored feedback items. |

**Docker note:** `config/site.json` is **not** baked into the image. Compose bind-mounts `./config/site.json`. Create that file **before** `docker compose up`, or Compose will fail the mount. After editing phrase/path, `docker compose restart` (or `up -d`) is enough — no full rebuild required.

Boot log line to confirm:  
`[boot] site-ops config: … | path=/… | phraseConfigured=true`

---

## Maps

Copyrighted adventure maps are **not** in the repo.

1. Drop images into `./maps/` (`.webp`, `.png`, `.jpg`, …), **or**  
2. In-app: **Campaign Map → Browse for map…** (stores under `DATA_DIR/maps/`).

A placeholder exists at `/maps/placeholder-map.svg` for smoke tests.

---

## Switching which copy Docker runs

Docker restarts the **container you last started** with `restart: unless-stopped`. It does not auto-follow a new clone folder.

1. In the old tree: `docker compose down`  
2. In the new tree: create `maps/`, `data-local/`, `config/site.json`, optional `.env`  
3. `docker compose up -d --build`

Only one stack should use host port **8080** (or the same `HOST_PORT`) and the fixed Compose `container_name` `beer-club-dnd-tracker` at a time.

To reuse old campaign data: copy the previous `data-local/` into the new tree’s `data-local/`.

After a machine reboot, the **Docker** service starts, then containers with `restart: unless-stopped` come back. There is no separate app startup entry — see `restart:` in `docker-compose.yml`.

---

## Native Node (no Docker)

```bash
mkdir -p maps data-local
cp config/site.example.json config/site.json   # then edit phrase
export DATA_DIR="$(pwd)/data-local"
export PORT=8080
node server.js
```

Windows PowerShell:

```powershell
New-Item -ItemType Directory -Force -Path maps, data-local | Out-Null
Copy-Item config/site.example.json config/site.json
$env:DATA_DIR = "$PWD\data-local"
$env:PORT = "8080"
node server.js
```

---

## Health check

```bash
curl -s http://127.0.0.1:8080/api/health
# or whatever HOST_PORT / PORT you set
```

---

## Related docs

| Doc | Audience |
|-----|----------|
| [README.md](README.md) | What the app is, features, ZimaOS notes, everyday use |
| [CONFIG.md](CONFIG.md) | This file — install knobs and host config |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Shared engineering status / feature tracker |
| `maps/README.md` | Map folder notes |
| `config/site.example.json` | Template for site-ops |

ZimaOS-specific compose quirks remain summarized in the README **Installing on ZimaOS** section; use the same folders/env ideas from this file when adapting paths under `/DATA/AppData/`.
