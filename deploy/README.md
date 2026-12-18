# Self-hosting the sync server

You only need a server to see **several computers on one dashboard**. The app
starts with a local dashboard automatically; connect a server from Devices
when you want to sync several computers.

The server (`tokenlens-server`) is one Rust binary with an SQLite database. It
receives usage numbers from the desktop apps, answers the dashboard, and
estimates costs from public price catalogs. This folder runs it in Docker behind
a TLS proxy (Caddy here; any proxy that terminates HTTPS works).

| File | What it does |
|---|---|
| `Dockerfile` | Builds the server image from the repository root (only `Cargo.toml`, `Cargo.lock`, `schema/`, `config/pricing-overrides.json`, `crates/usage-event/`, `server/` are used) |
| `compose.yaml` | Runs it; the port is published on `127.0.0.1:8787` only; data in `./data`, backups in `./backups` |
| `Caddyfile.example` | A site block for Caddy (HTTPS and reverse proxy) |
| `backup.sh` | Online backup into `./backups`, keeps 30 days |
| `restore-drill.sh` | Restores the newest backup into a scratch folder and starts a throwaway server on it, without touching the running one |

## Requirements

- A Linux host with Docker and the Compose plugin. 1 GB of free memory is
  enough to run it; building needs more (see "Resources").
- A domain name whose DNS points at the host, and a TLS proxy. The apps refuse
  plain `http://` except for `localhost`.
- Outbound HTTPS to `raw.githubusercontent.com`, `openrouter.ai` and
  `models.dev` for the daily price catalogs (optional, see "Cost estimates").

### Upgrading to 0.5.5

Update the server from this release's source before updating connected desktop
apps. This adds the device form-factor editing endpoint and schema v9 for
optional public GitHub profile fields. Migration automatically backs up an
existing database and preserves devices, pairing credentials, accounts and
usage history. Back up and test restoration before replacing a running server.

### Upgrading to 0.5.17

Back up and upgrade the server before updating connected desktop apps. Schema
v11 preserves immutable identity-registration history, so a computer can sign
back in after another computer retires its previous cloud identity without
reviving or overwriting the old one. Existing devices, events, accounts,
credentials and bindings are retained. Test restoration before replacing the
running server.

### Upgrading to 0.5.35

Back up and upgrade the server before updating connected desktop apps. Schema
v14 adds tenant-scoped partial indexes and tightens device-order recounting
with an automatic pre-migration backup while preserving all devices,
credentials, accounts, and usage history. Test restoration before replacing the
running server.

### Upgrading to 0.5.57

Back up v16 and test restoration in isolation before upgrading the server,
then update connected apps. Schema v17 adds generation timing; v18 preserves
leaderboard membership and public identities and defaults per-tool sharing
to off. The previous server cannot open v18. For rollback, preserve any new
writes and test the matching v16 backup with the old image before switching.

## 1. Build and start

```sh
git clone https://github.com/Dawn-4ever1/TokenLens.git
cd TokenLens/deploy
sudo mkdir -p data backups downloads && sudo chown 10001:10001 data backups downloads   # the container runs as uid 10001
docker compose up -d --build
docker compose ps                       # should become "healthy"
curl -s http://127.0.0.1:8787/healthz   # {"status":"ok"}
```

On a small host, build with one compile job so the build does not starve other
services of memory:

```sh
docker compose build --build-arg BUILD_JOBS=1 && docker compose up -d
```

Optional `.env` in this folder (both have defaults):

```sh
DASHBOARD_TIMEZONE=Asia/Shanghai   # day buckets on the dashboard (IANA name)
RUST_LOG=info
# TOKENLENS_STATS_TOKEN=...        # private /stats/{token} link; leave unset to disable
```

The listen address and database path are fixed in `compose.yaml` so `.env`
cannot expose the port to the internet.

### Public product and privacy pages

`/` and `/privacy` are static pages compiled into the server; their stylesheet
and logo are under `server/public/`. They do not provide a browser dashboard,
require a login, set cookies or load third-party resources. The homepage CSP
allows the bundled particle animation by its SHA-256 hash. The privacy page
and the optional operator page use the script-free policy.
The public page, stylesheet, logo and four fixed demo-screenshot asset routes stay public; `/stats/{token}` is an optional
operator-only page enabled only when `TOKENLENS_STATS_TOKEN`
is set. It shows aggregate daily page and download counts; no IP, user agent,
referrer or cookie is stored. The API, account and dashboard boundaries stay as
before. The home page reads standard browser platform hints to put the Mac or
Windows download button first and emphasize it, varies its cache by those
hints, and always keeps both choices available. It does not save the detected
platform. Update the hosted product description and privacy policy when data
collection, providers or retention behavior changes.

These files are included automatically by the normal server source archive and
Docker build. No new port, frontend service or Caddy route is required. After an
upgrade, check `https://<your domain>/` and `https://<your domain>/privacy`
anonymously, alongside `/healthz`. Self-hosters should adapt the policy and
contact route to their own operation.

### Website downloads and backup updates

Set `RELEASE_MIRROR_DIR=/app/downloads` and
`RELEASE_MIRROR_PUBLIC_BASE=https://<your domain>` in `.env`. The official
server anonymously reads the complete public GitHub Release, verifies its
checksums and updater signatures, and only then replaces the current mirror.
It serves the Windows and Apple-silicon installers from `/downloads/latest/`
and exposes a signed-update manifest at `/downloads/latest.json`. The desktop
tries GitHub first and uses this copy only when GitHub fails; updater signatures
and the app's fixed public key remain mandatory.

The website and updater consume your server's bandwidth when these URLs are
used. Synchronization is anonymous and sends no account, device or usage data.
An unavailable or incomplete mirror never replaces the last verified copy. The
`downloads/` directory must be writable by container uid 10001; keep it on the
same disk so publication can atomically rename the complete version directory.
It is derived from public Releases and does not belong in database backups.

## 2. HTTPS

Copy the block from `Caddyfile.example` into your Caddyfile, replace
`dashboard.example.com` with your domain, then:

```sh
caddy validate --config /etc/caddy/Caddyfile && caddy reload --config /etc/caddy/Caddyfile
curl -s https://dashboard.example.com/healthz   # {"status":"ok"}
```

## 3. Pair computers

```sh
docker compose exec dashboard tokenlens-server pair-code create
```

The code is printed only in this terminal, is valid for 10 minutes and works
once. In the app open **云端 → 免费使用云服务 → 使用自己的服务器** (or **设置 →
连接服务器 → 使用自己的服务器**), then enter `https://<your domain>` and the
code. Repeat for each additional computer you want in the same space.

```sh
docker compose exec dashboard tokenlens-server device list
docker compose exec dashboard tokenlens-server device revoke <device id>   # both tokens stop working at once
```

### Separate spaces (tenants)

Each tenant is an isolated space: computers in one tenant share a dashboard and
never see another tenant's data. Existing data lives in the personal tenant.
To give someone their own space:

```sh
docker compose exec dashboard tokenlens-server tenant create acme "Acme team"
docker compose exec dashboard tokenlens-server pair-code create --tenant acme
```

A computer's tenant is fixed by the code it was paired with.

### Hosted account sign-in (official Cloud only)

Account sign-in (GitHub, Google and email verification codes) is used by the
hosted `tokenlens.online` Cloud service, where each person's first sign-in
creates an isolated space and later sign-ins return to it. Self-hosted servers
connect directly with operator-issued pairing codes (`pair-code create`) under
**使用自己的服务器** without needing any OAuth app or email delivery setup.

**GitHub (recommended, no cost).** Create a GitHub App (Settings →
Developer settings → GitHub Apps), set its homepage to your domain, tick
**Enable Device Flow**, set **Account permissions → Email addresses** to
**Read-only** (leave Webhook off and grant no repository permissions), then put
its Client ID in `.env`. No client secret is needed and the app never stores
one.

```sh
TOKENLENS_GITHUB_CLIENT_ID=Iv1.xxxxxxxxxxxx
```

**Google (optional).** Google has no device-code flow for desktop apps, so the
server runs a standard web authorization-code flow with PKCE: the user signs in
on `accounts.google.com` in their browser and Google redirects back to this
server. In [Google Cloud Console](https://console.cloud.google.com/) create a
project, configure the OAuth consent screen (External; the `openid`, `email`
and `profile` scopes; add yourself as a test user while in "Testing"), then
create an **OAuth client ID → Web application** and add this authorized
redirect URI:

```
https://tokenlens.online/api/auth/google/callback
```

Put the client id and secret in `.env` (both stay on the server; the app never
sees them). Self-hosters register their own redirect URI and set
`TOKENLENS_GOOGLE_REDIRECT_URI` to match it exactly.

```sh
TOKENLENS_GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
TOKENLENS_GOOGLE_CLIENT_SECRET=xxxxxxxx
# TOKENLENS_GOOGLE_REDIRECT_URI=https://tokenlens.online/api/auth/google/callback
```

**Email code (fallback).** Set `TOKENLENS_EMAIL_API_KEY` and
`TOKENLENS_EMAIL_FROM`; Resend's free tier (3,000 mails/month) is enough for a
small team. Add `TOKENLENS_PAIRING_KEY` so members can see their space's
reusable pairing code again. Then restart:

```sh
docker compose up -d
```

Without these values the sign-in endpoints answer "service unavailable" and the
pairing-code flow above keeps working exactly as before. Device tokens stay
separate from account sessions. Signing out disconnects this computer's cloud
connection and returns its dashboard to local data without stopping collection
or deleting cloud devices and history.

## 4. Cost estimates

The server downloads three public price catalogs (LiteLLM, OpenRouter,
models.dev) once a day into `data/tokscale/` (about 15 MB, safe to delete) and
re-prices stored events when they change. Costs are "API-equivalent"
estimates, not your bill.

```sh
docker compose exec dashboard tokenlens-server pricing refresh   # download now
docker compose restart dashboard                                 # use the new catalogs at once (otherwise within 24 h)
docker compose exec dashboard tokenlens-server pricing report    # which models have prices
```

Without internet access set `PRICING_REFRESH=off` in `.env` and copy
`pricing-*.json` files into `data/tokscale/cache/` yourself; otherwise costs
stay "unpriced".

## 5. Backups

Run as root in this folder (backups belong to the container user, mode 600):

```sh
./backup.sh
./restore-drill.sh      # ends with "Restore drill passed."
```

Daily at 04:15 (host time), in root's crontab:

```cron
15 4 * * * /path/to/TokenLens/deploy/backup.sh >> /path/to/TokenLens/deploy/backups/backup.log 2>&1
```

Backups run while the server keeps serving; each file is integrity-checked
before it is kept. Copy `backups/` off the host regularly: a backup on the same
disk does not survive losing the host.

## 6. Restore

```sh
docker compose stop dashboard
docker compose run --rm --no-deps dashboard tokenlens-server restore /app/backups/<file>.sqlite
docker compose start dashboard
```

`restore` checks the backup first and keeps the replaced database as
`data/tokenlens.sqlite.before-restore-<time>.sqlite`. After a restore the
server gets a new store id, and every paired app re-sends its full history on
its next upload or heartbeat, so events newer than the backup come back as long
as the computers still have their agent logs. Computers paired after the backup
must pair again.

## 7. Upgrade

Pull or copy the new code (`data/` and `backups/` are never overwritten), then:

```sh
./backup.sh
docker compose build                     # add --build-arg BUILD_JOBS=1 on small hosts
./restore-drill.sh                       # the new image against the newest backup
docker compose up -d --no-build          # about one second of downtime
```

Before a schema change the server saves `data/*.pre-migration-<version>.sqlite`
by itself. **Upgrade the server before the apps**: a newer app may send fields
an older server rejects.

## Resources

- Running: the image is about 150 MB; the database grows by about 8 MB per
  10,000 events; up to 30 daily backups are kept.
- Building: a Rust toolchain image (about 1 GB) plus compile cache; the server
  includes tokscale's pricing engine and builds a bundled OpenSSL, so expect
  10–15 minutes with one job and a peak of about 1.5 GB of memory.
  `docker builder prune -f` and `docker image rm rust:1-slim-bookworm` free the
  space afterwards; the next build then starts from scratch.
