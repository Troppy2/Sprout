<div align="center">

# 🌱 Sprout

**Give any AI model your browser, one site and one capability at a time.**

An MCP server and Chrome extension that lets any MCP client (Claude Code, OpenCode, Codex, Cursor, Claude Desktop) see and use your real, logged-in Chrome, with permissions you grant per site.

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-orange.svg)
![Chrome 120+](https://img.shields.io/badge/chrome-120%2B-4285F4.svg)
![Node 22+](https://img.shields.io/badge/node-22%2B-339933.svg)
[![Contributions welcome](https://img.shields.io/badge/contributions-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Why Sprout](#why-sprout) · [How it works](#how-it-works) · [Quick setup](#quick-setup) · [Security](#security-model) · [Roadmap](#roadmap) · [Contributing](#contributing)

</div>

> [!WARNING]
> Sprout is **pre-alpha**. It drives your real browser, where you are signed in to everything. Do not point it at accounts you care about yet. Use the local test pages in `server/fixtures/`.

## Why Sprout

Several tools already let an AI agent use your real browser. Most of them approve once, at connect time, and then the agent has every site you are signed in to.

Sprout starts from the opposite end:

- **Every site starts with no access.** The first time the agent needs a site, Sprout asks you in its own window.
- **Two levels per site.** *Look* allows screenshots and reading. *Act* also allows clicking and typing.
- **Risky actions ask.** Send, buy, delete, post, and form submits need a confirm every time, even on a site you allowed to *Act*. Auto mode, off by default, turns these prompts off.
- **Stop always wins.** A Stop button and a shortcut (Alt+Shift+S) pause everything. Password, one-time-code and card fields pause the agent and hand control back to you, in auto mode too.
- **Any model.** Sprout is a plain MCP server. The checks run in the extension, not in the prompt, so they hold even with a small or careless model.

## How it works

```
MCP client (Claude Code, OpenCode, Codex, Cursor...)
   │  MCP over stdio
Sprout server (Node)
   │  local pipe, mutual HMAC on a per-session secret
Sprout host (Node, started by Chrome)
   │  Chrome native messaging, pinned extension id
Sprout extension (Chrome MV3)
   │  gate: halted? tab in the Sprout group? site granted at this level?
   │  chrome.debugger (CDP), chrome.tabs, chrome.tabGroups
Your Chrome, one green "Sprout: <client>" tab group per agent
```

- Each agent only touches tabs in its own green group (`Sprout: opencode`, `Sprout: codex`). Many clients can drive one Chrome at once.
- It uses the Chrome DevTools Protocol through `chrome.debugger`, so clicks are real browser input, not injected scripts. Chrome shows a "started debugging this browser" banner while Sprout is attached.
- Tool names mirror Claude in Chrome (`tabs_context`, `navigate`, `computer`, `read_page`, `find`), so prompts written for it carry over.

## Features

| Tool | What it does | Status |
|------|--------------|--------|
| `ping` | Checks the extension is connected | ✅ |
| `tabs_context`, `tabs_create` | Lists and opens tabs in your agent's group | ✅ |
| `navigate` | Loads a URL, or goes back or forward | ✅ |
| `read_page`, `find`, `get_page_text` | Reads the page: a short map first, then regions and refs | ✅ |
| `computer` | Screenshot, click, type, scroll and keys | ✅ |
| `wait_for` | Waits for the page to change | ✅ |
| `fill_credential` | Signs in with a login you saved; the model never sees the password | ✅ |
| Per-site grants + approve window | Look / Act per site, asked on first use | ✅ |
| Stop, halt, submit confirm | You stay in control | ✅ |
| Auto mode | Dashboard setting that skips the prompts. Off by default | ✅ |
| Overlay and agent cursor | Watch the agent work | ✅ |
| Many agents at once | One group per MCP client, no port, no token | ✅ |
| CAPTCHA, 2FA and payment detection | Pauses and hands off to you | 📋 Planned |
| File upload, dialogs, forms | | 📋 Planned |

Also in place: a navigation guard that blocks redirects and iframes to local network addresses, blocks downloads from Sprout tabs, and refuses `file:`, `chrome:`, and other non-web schemes.

## Quick setup

Requirements: Node 22+, Chrome 120+, and an MCP client.

```bash
npx sprout-browser setup
```

It installs Sprout into `~/.sprout`, registers the native host, lists the MCP clients it finds, and adds Sprout to them after you say yes. Then:

1. In `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and choose the `.sprout/extension` folder in your home directory.
2. Restart your MCP client and check that Sprout is listed.

No token, no port. Ask your agent: *"Use Sprout to open example.com and take a screenshot."*

To build from source instead:

```bash
git clone https://github.com/Troppy2/Sprout.git
cd Sprout
node scripts/setup.mjs
```

Then load `extension/dist` as the unpacked extension. For other MCP clients, flags, troubleshooting, and the manual steps, see **[SETUP.md](SETUP.md)**.

Want your coding agent to handle setup? Copy the **[agent setup prompt](SETUP.md#have-an-agent-set-up-sprout)**, including instructions for OpenCode and a connection check.

### Test pages

```bash
cd server && npm run fixtures     # http://127.0.0.1:8787/
```

Sprout blocks local addresses by default. To use the test pages, open the Sprout dashboard and turn on **Allow local addresses**.

## Using Sprout from your agent

Sprout is a plain stdio MCP server, so any MCP client can use it. Add it once:

```json
{ "mcpServers": { "sprout": { "command": "node", "args": ["/absolute/path/to/Sprout/server/dist/index.js"] } } }
```

(Codex uses `[mcp_servers.sprout]` in `~/.codex/config.toml`; see [SETUP.md](SETUP.md#3-add-the-server-to-your-mcp-client).)

Then just ask in plain language. The server sends the model instructions on how to use the tools safely. Examples:

- *"Use Sprout to open news.ycombinator.com and tell me the top 3 stories."*
- *"Open my GitHub notifications in Sprout and summarize them."*
- *"With Sprout, go to example.com, take a screenshot, and describe the page."*

What happens: the model calls `tabs_create` (opens a tab in its own green group), `navigate`, then `computer` with `screenshot` to look. Run two clients at once (for example OpenCode and Codex) and each gets its own group; neither can touch the other's tabs. Open the Sprout popup, then **Open dashboard**, to see who is connected.

## Security model

Sprout gives an AI model your signed-in browser, so it is built around what that model is allowed to do, not around trusting it.

**What Sprout enforces in code:**
- Nothing listens on a network port. Servers reach Chrome through a local pipe with a mutual HMAC handshake, and the host accepts only the Sprout extension.
- Each agent only touches tabs in its own tab group.
- Only `http:` and `https:` pages. Local network addresses, redirects to them, and downloads are blocked.
- Per-site Look / Act grants, set only by you, in the extension's own window.
- Submit-class actions confirm every time; password fields and Stop pause everything.
- Page text is stripped of hidden content and scanned for prompt injection before your model reads it.
- **Auto mode** turns off the site, submit and login prompts, and strips a flagged page instead of pausing. Leave it off unless you accept that.

**What it does not do:**
- **Page content goes to your model.** Sprout sends screenshots and page text only to your local MCP client, but the client sends them to whatever model it uses. If that is a cloud model, your page content leaves your machine.
- **It does not stop prompt injection.** A page can try to talk the model into things. Sprout marks page text as untrusted and limits what the model *can* do, but on a site you allowed to *Act*, a fooled model can still click and type there.
- **It cannot close your client's other tools.** If your agent also has a shell or web access, a fooled model could use those.
- **It never solves CAPTCHAs** or tries to get past bot detection. It does not detect them automatically yet, so take over yourself. Respect each site's terms of service.

Found a vulnerability? Please report it privately. See [Reporting security issues](CONTRIBUTING.md#reporting-security-issues).

## Roadmap

- [x] **M1** Bridge, tabs, navigation, screenshots, navigation guard
- [x] **M2** Per-site grants, central gate, approve window, page reading
- [x] **M3** Click, type, scroll, keys, Stop, halt, submit confirm
- [ ] **M4** Overlay and agent cursor (done), CAPTCHA and payment detection
- [ ] **M5** Dialogs, forms, console and network reading, gated uploads
- [ ] **M7** Tested setup guides for each MCP client
- [x] **M8** Native messaging (no open port)
- [ ] Install from npm (done) and the Chrome Web Store

## Contributing

Contributions are welcome, especially security reviews, test pages, and setup guides for MCP clients. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Everyone taking part agrees to the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
