<div align="center">
  <img src="server/public/assets/tokenlens.svg" width="72" height="72" alt="TokenLens">
  <h1>TokenLens</h1>
  <p><strong>See where your AI coding tokens actually go — across agents, models, sessions, and computers.</strong></p>
  <p>
    <a href="https://tokenlens.online/"><img src=".github/readme/badge-website-en.svg" alt="Website: tokenlens.online"></a>
    <a href="https://github.com/Dawn-4ever1/TokenLens/releases/latest"><img src=".github/readme/badge-release-en.svg" alt="Download: Latest Release"></a>
    <a href="#download"><img src=".github/readme/badge-platform.svg" alt="Platform: Windows 10/11 · macOS 11+"></a>
    <a href="#privacy"><img src=".github/readme/badge-local-en.svg" alt="Local-First: Privacy Safe"></a>
    <a href="LICENSE"><img src=".github/readme/badge-license.svg" alt="License: MIT"></a>
  </p>
  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#highlights">Highlights</a> · <a href="#download">Download</a> · <a href="#supported-agents">Supported Agents</a> · <a href="#two-ways-to-use-it">Local &amp; Cloud</a> · <a href="#privacy">Privacy</a> · <a href="#build-from-source">Build</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/overview-en-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/overview-en-light.webp">
    <img src=".github/readme/overview-en-light.webp" alt="TokenLens Overview dashboard with synthetic demo data, showing total tokens, API-equivalent cost, cache hit rate, top agents, top models with output TPS, and daily trend." width="100%">
  </picture>
  <p><sub>Synthetic demo data · Switches automatically with GitHub Light &amp; Dark theme · Early release (<code>0.x</code>) · English &amp; Simplified Chinese UI</sub></p>
</div>

---

## Highlights

- **Token anatomy, separated** — Input, output, cache read, cache write, and reasoning tokens are broken out apart, because cache reads often make up 90%+ of raw totals and are not what you pay for.
- **Period averages & leaderboards** — Compare each bar in Overview with the average for the selected period. On a supported server, sign in to see daily, weekly, and monthly token rankings.
- **API-equivalent cost reference** — Estimated daily from the public LiteLLM, OpenRouter, and `models.dev` price catalogs. Clearly marked as a reference (*not your bill*: subscriptions, team plans, and relays can differ substantially; Qoder preserves original credits).
- **Output speed & session insights** — Compare average output TPS by model on Overview (including subagents) and check main-session TPS right in the Sessions list. Session details show main-session speed summaries, per-turn elapsed time and TPS, subagents' shares of tokens and cost, and flags when cache reads drop sharply while writes spike. Only fully timed, measured turns count; timings can include waiting and tool calls.
- **Subscription limits & pace forecast** — Check Codex and Claude Code 5-hour and weekly quotas, reset countdowns, 80%+ warnings, and usage pace on the Limits page. Devin (formerly Windsurf) daily and weekly limits and JetBrains AI monthly credits appear there too if you use them. When enough data is available, a pace estimate shows whether remaining quota may last until reset. Read locally on demand — no network requests, no credentials, nothing uploaded.
- **Optional desktop pet** — Five built-in characters (TokenLens originals Lens and Gugu Gaga, plus Clawd, Codey, and Whaley) and local ZIP import for custom pets. Active days, streaks, sessions, and token usage unlock five growth stages with toggleable head-worn accessories (paper crown, star headband, silver crown, and golden star crown with halo). Includes daily idle activities, nine tap actions per character, gentle wave alerts when Claude Code or Codex finishes a long turn, and native rendering on macOS. Optionally enable Live AI Butler to see running, waiting-for-confirmation, and error states for T3 Code, Claude Code, Codex, and Qoder tasks in real time, and click to jump back to the original window.
- **English & Simplified Chinese UI** — Follows your system language or switches instantly in Settings across the dashboard, desktop pet, tray, and menus.
- **Light in the background** — A native Tauri 2 tray app on Windows and macOS that reads logs on file changes (plus lightweight active-log probing so long Codex turns appear promptly) and destroys its WebView on close. On macOS, it can optionally show today's abbreviated total in the menu bar.
- **Verified in-app updates** — Checks GitHub first and falls back to the verified release mirror on `tokenlens.online` (auto-check can be turned off in Settings). Downloads and installs a Minisign-verified update only when you choose.

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/readme/trends-en-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset=".github/readme/trends-en-light.webp">
        <img src=".github/readme/trends-en-light.webp" alt="TokenLens Trends page with stacked daily bars, period comparison, calendar, and weekday-by-hour heatmap." width="100%">
      </picture>
      <p><strong>Trends &amp; Activity Heatmap</strong><br>Hourly, daily, weekly, and monthly stacked usage by tool, model, device, or project — paired with week-over-week comparisons, calendar views, and a weekday × hour rhythm heatmap.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/readme/session-detail-en-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset=".github/readme/session-detail-en-light.webp">
        <img src=".github/readme/session-detail-en-light.webp" alt="TokenLens Session detail drawer showing token breakdown, subagent token and cost shares, main-session speed summary, per-turn TPS, and cache-shift flags." width="100%">
      </picture>
      <p><strong>Session Speed &amp; Per-Turn Drill-Down</strong><br>Search sessions by saved title, ID, model, or project and compare main-session TPS in the list. Open any session for per-turn token splits, latency and TPS, subagent token and cost shares, and cache-shift flags.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/readme/quota-en-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset=".github/readme/quota-en-light.webp">
        <img src=".github/readme/quota-en-light.webp" alt="TokenLens Limits page showing Claude Code and Codex 5-hour and weekly quotas, reset countdowns, and usage pace estimates." width="100%">
      </picture>
      <p><strong>Subscription Limits &amp; Pace Forecast</strong><br>See the latest 5-hour and weekly limits saved locally by Codex and Claude Code, complete with reset countdowns, elapsed-window markers, and pace forecasts — all read locally without credentials or network calls.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/readme/pet-en-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset=".github/readme/pet-en-light.webp">
        <img src=".github/readme/pet-en-light.webp" alt="TokenLens Pet page showing Lens wearing the Lv.3 star headband, grouped action preview buttons, growth levels, and character gallery." width="100%">
      </picture>
      <p><strong>Desktop Pet &amp; Growth</strong><br>Pick from five built-in companions or import a custom ZIP pet pack. Preview idle routines, tap reactions, and AI-done wave alerts, and unlock head-worn growth crowns as you code.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/readme/devices-en-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset=".github/readme/devices-en-light.webp">
        <img src=".github/readme/devices-en-light.webp" alt="TokenLens Devices page comparing usage, collector status, and sync progress across Mac and Windows computers." width="100%">
      </picture>
      <p><strong>Multi-Computer Sync &amp; Coverage</strong><br>Track desktops and laptops side by side, check tracker version, scan freshness, and upload backlog, and spot which agents have logs on each machine.</p>
    </td>
    <td width="50%" valign="top">
      <p><strong>Built for Daily Checking</strong></p>
      <ul>
        <li><strong>Instant scope switching</strong> — Toggle between <em>All devices</em>, <em>This device</em>, or any individual machine right from the header.</li>
        <li><strong>Custom range calendar &amp; drill-down</strong> — Pick presets or exact date spans in the built-in range calendar, filter by agent, model, or project, and click any tool or calendar day to jump straight into matching sessions.</li>
        <li><strong>Click any number for exact digits</strong> — Toggle between compact abbreviations (<code>175M</code>) and full exact counts anywhere on screen.</li>
        <li><strong>Offline-resilient queue</strong> — Local SQLite storage and an independent outbox ensure zero missed events while offline, with automatic backfill when connected.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/readme/styles-en-dark.webp">
        <source media="(prefers-color-scheme: light)" srcset=".github/readme/styles-en-light.webp">
        <img src=".github/readme/styles-en-light.webp" alt="Comparison of the three TokenLens visual styles: Cozy, Terminal, and Paper." width="100%">
      </picture>
      <p><strong>Three Visual Styles, Light &amp; Dark</strong> — Switch anytime between <strong>Cozy</strong> (warm rounded cards &amp; gradient bars), <strong>Terminal</strong> (monospace numerals &amp; compact grid), and <strong>Paper</strong> (editorial headings &amp; slim ink bars). Numbers and workflows stay identical.</p>
    </td>
  </tr>
</table>

---

## Download

Get the recommended installer from the [TokenLens Website](https://tokenlens.online/), or browse all versions on [GitHub Releases](https://github.com/Dawn-4ever1/TokenLens/releases):

| System | Installer | Notes |
|---|---|---|
| **Windows 10 / 11** (`x64`) | `TokenLens_<version>_x64-setup.exe` | NSIS installer (current-user install) |
| **macOS 11+** (`Apple silicon`) | `TokenLens_<version>_aarch64.dmg` | Intel Macs are not pre-packaged; [build from source](#build-from-source) |

<details>
<summary><strong>First launch: seeing "Windows protected your PC" or macOS "cannot be verified"? (Click to expand)</strong></summary>

The desktop installers are not commercially code-signed yet, so your OS will ask once on first launch:

- **Windows**: On *"Windows protected your PC"*, click **More info**, then **Run anyway**.
- **macOS**: Drag **TokenLens** into **Applications** and open it from there. If macOS says the developer cannot be verified, open **System Settings → Privacy & Security** and click **Open Anyway**. If macOS reports the app as damaged, run this once in Terminal:

  ```sh
  xattr -cr /Applications/TokenLens.app
  ```

</details>

---

## Supported Agents

TokenLens automatically discovers supported AI coding agents on your machine with zero per-tool configuration.

<table>
  <tr>
    <td align="center" width="160"><img src=".github/readme/brands/claude.svg" width="28" height="28" alt="Claude Code"><br><sub><strong>Claude Code</strong></sub></td>
    <td align="center" width="160"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/readme/brands/openai-dark.svg"><source media="(prefers-color-scheme: light)" srcset=".github/readme/brands/openai-light.svg"><img src=".github/readme/brands/openai-light.svg" width="28" height="28" alt="Codex"></picture><br><sub><strong>Codex</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/qoder.png" width="28" height="28" alt="Qoder"><br><sub><strong>Qoder</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/gemini.png" width="28" height="28" alt="Gemini CLI"><br><sub><strong>Gemini CLI</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/opencode.svg" width="28" height="28" alt="OpenCode"><br><sub><strong>OpenCode</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/kimi.png" width="28" height="28" alt="Kimi"><br><sub><strong>Kimi</strong></sub></td>
  </tr>
  <tr>
    <td align="center" width="160"><img src="app/src/assets/brands/qwen.png" width="28" height="28" alt="Qwen Code"><br><sub><strong>Qwen Code</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/openclaw.svg" width="28" height="28" alt="OpenClaw"><br><sub><strong>OpenClaw</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/deepseek.png" width="28" height="28" alt="DeepSeek Harness"><br><sub><strong>DSH</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/zcode.png" width="28" height="28" alt="ZCode"><br><sub><strong>ZCode</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/workbuddy.png" width="28" height="28" alt="WorkBuddy"><br><sub><strong>WorkBuddy</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/antigravity.png" width="28" height="28" alt="Antigravity"><br><sub><strong>Antigravity</strong></sub></td>
  </tr>
  <tr>
    <td align="center" width="160"><img src="app/src/assets/brands/cline.png" width="28" height="28" alt="Cline"><br><sub><strong>Cline</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/roocode.png" width="28" height="28" alt="Roo Code"><br><sub><strong>Roo Code</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/kilo.svg" width="28" height="28" alt="Kilo Code"><br><sub><strong>Kilo Code</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/amp.svg" width="28" height="28" alt="Amp"><br><sub><strong>Amp</strong></sub></td>
    <td align="center" width="160"><img src="app/src/assets/brands/factory.svg" width="28" height="28" alt="Droid"><br><sub><strong>Droid</strong></sub></td>
    <td align="center" width="160"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/readme/brands/copilot-dark.svg"><source media="(prefers-color-scheme: light)" srcset=".github/readme/brands/copilot-light.svg"><img src=".github/readme/brands/copilot-light.svg" width="28" height="28" alt="GitHub Copilot"></picture><br><sub><strong>Copilot</strong></sub></td>
  </tr>
</table>

<details>
<summary><strong>All supported tools &amp; how Qoder tokens / credits are handled (Click to expand)</strong></summary>

- **Additional auto-discovered tools** (via [tokscale](https://github.com/junhoyeo/tokscale) at a pinned revision): **Trae**, **Kiro**, **Augment**, **CodeBuddy**, **Zed**, **Warp**, **Goose**, **Junie**, **Crush**, **Grok CLI**, **Devin CLI / Desktop**, **Kilo CLI**, **LM Studio**, **Cherry Studio**, **Codebuff**, **Hermes**, **Pi**, and other compatible clients.
- **Qoder International &amp; Qoder CN (IDE, Desktop, and CLI)**: TokenLens uses its own Qoder adapter rather than upstream's Qoder parser. Recorded IDE token counts are read directly; credits-only sessions are converted via calibrated rates (`qoder-intl`) while keeping the original credits intact (`qoder-cn` keeps credits without fabricating tokens). Legacy bridge copies in `~/.qoder-cn/projects` are skipped by session fingerprint so usage is never double-counted.

</details>

---

## Two Ways to Use It

<table>
  <tr>
    <td width="50%" valign="top">
      <p><strong>1. On This Computer (Default)</strong></p>
      <ul>
        <li>Opens directly onto your local dashboard — <strong>no server or account required</strong>.</li>
        <li>Runs the exact same sync server code in-process on local SQLite.</li>
        <li>Local collection keeps working offline and refreshes public price catalogs daily.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p><strong>2. Across Several Computers</strong></p>
      <ul>
        <li>Open the Cloud page and connect <a href="https://tokenlens.online">https://tokenlens.online</a> for free using GitHub, Google, or an email code — sign in with the same account on each Mac or Windows PC.</li>
        <li>Signing out returns this computer to its local dashboard without deleting cloud devices or history.</li>
        <li>Or host your own server via <a href="deploy/README.md">deploy/README.md</a> and connect with a one-time pairing code. Local history is preserved and backfilled automatically.</li>
      </ul>
    </td>
  </tr>
</table>

---

## Privacy

- **Numbers and labels only** — Only statistical fields leave your agent logs: token counts, agent and model names, timestamps, session IDs, tool-saved session titles, project folder name, and a one-way hash of the workspace. **Prompts, answers, code, file contents, and full file paths are never stored in the database or uploaded.**
- **Local-only limits & pet reads** — When the dashboard window or optional desktop pet is open, Codex, Claude Code, Devin, and JetBrains AI subscription limits are read from their local records on demand (never stored, uploaded, or queried over the network, and without accessing sign-in credentials). AI completion alerts read only local end-of-turn markers. Live AI Butler is off by default; when enabled, it only reads T3 Code's local state or, with your consent, adds one-click-reversible notification entries to the selected tools' settings. Live task status stays in memory only and is never uploaded.
- **Staying signed in** — On an updated server, using the dashboard renews your sign-in for 30 days. Background sync alone does not renew it. Network failures and proxy sign-in prompts do not sign you out. An upgrade never sends a legacy hosted session to a self-hosted server. If your sign-in expires, use the banner to sign in again. Your computer keeps recording local usage.
- **Opt-in leaderboard** — Joining is anonymous by default. Signed-in users on your server see your rank and synced token totals across all devices, including usage earlier in the period. You can see your own breakdown by tool. Others see it only if you choose to share it. Changing sharing assigns a new alias without changing your published profile. Only after you preview and confirm a public profile will they see your name, optional avatar, and TokenLens ID. Your email stays private. Switch back to anonymous or leave at any time.
- **OS-keychain credentials** — Device ingest/read tokens and account sessions live in the macOS Keychain or Windows Credential Manager, never reach the WebView, and are stored on the server as hashes only.
- **Local stays local** — In local mode, zero usage data is uploaded. Read the full [Privacy Policy](https://tokenlens.online/privacy).
- **Anonymous update checks** — When enabled, checks run via anonymous GET requests ~10 seconds after launch and every 24 hours (GitHub first, verified release copy on `tokenlens.online` fallback) with no usage data or credentials sent. Updates are Minisign-verified before installation and can be turned off in Settings.

---

## Build from Source

Prerequisites: **Rust** (stable), **Node.js 24**, and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

<details>
<summary><strong>Commands, test suite &amp; repository layout (Click to expand)</strong></summary>

Build and run the desktop app:

```sh
cd app
npm ci
npm run tauri dev        # desktop app with hot reload
npm run tauri build      # build an installer for this system
```

Run the test suites:

```sh
cargo test --workspace   # collector, server, and app shell
cd app && npm test       # frontend unit tests (Vitest)
npm run test:e2e         # UI tests in Chrome (Playwright, synthetic mock data)
```

| Path | What it is |
|---|---|
| `app/` | Tauri 2 desktop app: React + TypeScript UI in `src/`, Rust shell in `src-tauri/` |
| `crates/collector-core/` | Reads agent logs (`tokscale` + Qoder adapter), queues and uploads usage events |
| `crates/usage-event/` | Shared usage event schema and validation (`schema/usage-event.v1.json`) |
| `collector/` | Command-line collector for testing and headless machines |
| `server/` | Sync server (`axum` + SQLite WAL): pairing, ingest, dashboard API, pricing, public site |
| `deploy/` | Docker Compose, Caddy, backup, and restore scripts for self-hosting |
| `scripts/` | Release, packaging, and privacy verification scripts; `reconcile/` compares with a legacy Hub |

> Code comments occasionally reference design notes such as `D0xx`; those internal design logs are not part of this public repository.

</details>

---

## Credits

- [tokscale](https://github.com/junhoyeo/tokscale) (`MIT`) — parses agent logs and provides catalog-based pricing.
- [TokenTracker](https://github.com/xiufengsun/TokenTracker) (`MIT`) — inspiration for the warm colour system.
- Lens and Gugu Gaga are original TokenLens characters. Third-party pet characters belong to their respective owners. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and the project's independent status.
- Agent and vendor marks belong to their respective owners and are used solely to identify each tool; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
