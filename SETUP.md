# Setting up Sprout

Sprout is pre-alpha and not on a store yet, so you build it from source. This page covers the full setup. For the short version, see the [README](README.md#quick-setup).

## Requirements

- Node 22 or newer
- Chrome 120 or newer
- An MCP client (Claude Code, OpenCode, Codex, Cursor, Claude Desktop, VS Code Copilot)
- Windows, macOS, or Linux

## Quick setup (any OS)

```bash
git clone https://github.com/Troppy2/Sprout.git
cd Sprout
node scripts/setup.mjs
```

The script:

1. Installs packages and builds the extension and the server.
2. Registers the Sprout native host for your user (no admin): writes `~/.sprout/host/` and tells Chrome, Edge, Brave and Chromium where it is.
3. Adds Sprout to the Codex config, if you have one. It backs up the file first to `config.toml.bak-sprout`. Re-running it replaces the Sprout entry and nothing else.
4. Opens `chrome://extensions` and the `extension/dist` folder.

Then finish two steps by hand. Chrome does not let scripts load extensions, so these stay manual:

1. In `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose `extension/dist`. Do not choose `extension/`.
2. Restart your MCP client and check that Sprout is listed.

There is no token to paste. Chrome starts the Sprout host when the extension loads, and the host and your MCP servers find each other through a local pipe secured by a per-session secret.

Flags:

| Flag | Effect |
|------|--------|
| `--no-open` | Build and configure only. Do not open Chrome and Explorer. |
| `--no-codex` | Skip the Codex config step. |

Only the host registration (for example after moving the repo):

```bash
node scripts/setup.mjs register-host
```

## Have an agent set up Sprout

Paste this into an agent that can run terminal commands and edit local files, such as OpenCode, Codex, Claude Code, or Cursor. Replace the client name and install folder first.

```text
Set up Sprout for me on this computer.

My MCP client: OpenCode
Install folder: [absolute path where I want Sprout, or my existing clone]
Repository: https://github.com/Troppy2/Sprout.git

1. Check that Node 22+ and Chrome 120+ are installed. If either is
   missing, explain what I need to install before continuing.
2. Use my existing Sprout clone if present; otherwise clone the repository
   into the install folder. Read SETUP.md and scripts/setup.mjs first.
   Preserve existing work and do not commit or push anything.
3. Run node scripts/setup.mjs for Codex. For another client, run
   node scripts/setup.mjs --no-codex so it does not change Codex's config.
4. Configure Sprout as a local stdio MCP server in my chosen client.
   Use command "node" and the absolute path to server/dist/index.js.
   Check the client's current official MCP documentation for its config
   location and schema. Do not assume OpenCode uses mcpServers.
   Back up any existing config before editing, preserve other entries,
   and avoid adding a duplicate Sprout server.
5. Tell me when to restart the client so it starts the server. There is no
   pairing token: Chrome starts the Sprout native host, which the setup
   script registered. Never read or print ~/.sprout/session.
6. Hand me the manual Chrome steps with the absolute extension/dist path:
   open chrome://extensions, enable Developer mode, choose Load unpacked,
   select extension/dist. Wait for me to finish these steps and restart
   the client as needed.
7. When Sprout tools are available, call ping, then tabs_context,
   tabs_create, navigate to https://example.com, and computer with
   action "screenshot". Inspect the screenshot to verify it worked.
   Use Sprout for this check, in its own tab group.
8. Report what succeeded and any remaining blocker. If this session cannot
   see newly added MCP tools until a restart, give me a resume prompt.
   Do not claim the browser connection works until a Sprout call succeeds.
```

The agent handles the build, host registration and client configuration. You handle loading the unpacked extension and restarting the client. Sprout supports tabs, navigation, screenshots, page reading, clicking, typing and saved logins.

After restarting, paste this to finish verification:

```text
Finish verifying my Sprout setup. Use Sprout to ping the extension,
list its tabs, create a tab, navigate to https://example.com, and take
and inspect a screenshot. Report any tool error and the next setup step.
```

## Manual setup

Use this if the script fails or you use a client other than Codex.

### 1. Build

```bash
cd server && npm install && npm run build && cd ..
cd extension && npm install && npm run build && cd ..
```

### 2. Load the extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose `extension/dist`.

### 3. Add the server to your MCP client

Replace the path with the absolute path to your clone.

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.sprout]
command = "node"
args = ['C:\Users\you\Desktop\Sprout\server\dist\index.js']
```

Use single quotes around Windows paths so the backslashes are kept as written.

**Clients that use `mcpServers`** (for example Claude Code and Cursor):

```json
{
  "mcpServers": {
    "sprout": {
      "command": "node",
      "args": ["/absolute/path/to/Sprout/server/dist/index.js"]
    }
  }
}
```

**Claude Desktop** uses the same `mcpServers` shape in `claude_desktop_config.json`. The classic location is `%APPDATA%\Claude\` (Windows) or `~/Library/Application Support/Claude/` (macOS). Newer Windows Store builds keep it in `%LOCALAPPDATA%\Claude-Data\claude_<id>\` instead; open **Settings > Developer > Edit Config** to find yours. Quit and reopen the app after editing.

**VS Code (GitHub Copilot agent mode)** uses `servers`, in your user `mcp.json` (Command Palette: **MCP: Open User Configuration**) or a workspace `.vscode/mcp.json`:

```json
{
  "servers": {
    "sprout": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/Sprout/server/dist/index.js"]
    }
  }
}
```

Check your client's docs for the file location and schema. For OpenCode, use its local MCP server configuration rather than pasting this `mcpServers` example; the agent prompt above includes that check.

### 4. Register the native host

```bash
node scripts/setup.mjs register-host
```

This writes a launcher and `com.sprout.host.json` to `~/.sprout/host/` and registers it under your user (Windows: `HKCU\Software\Google\Chrome\NativeMessagingHosts`). Re-run it if you move the repo.

### 5. Try it

Ask your agent: *"Use Sprout to open example.com and take a screenshot."*

If a tool says "Chrome is not running, or the Sprout extension is off", open Chrome with Sprout loaded. Open the Sprout dashboard (popup, **Open dashboard**): the setup check shows whether the host is linked.

## Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| "Chrome is not running, or the Sprout extension is off" | Open Chrome with the extension loaded. The next call connects; no client restart needed. |
| Dashboard setup check says "Sprout host not linked" | Run `node scripts/setup.mjs register-host`, then reload the extension. |
| "Another Chrome profile or Sprout host owns the pipe" | Sprout runs in one Chrome profile at a time. Close the other profile's Chrome. |
| A tool says the tab belongs to another agent | Each MCP client has its own tab group. Use `tabs_create` to open your own tab. |
| Clicking "Load unpacked" picks the wrong folder | Choose `extension/dist`, not `extension/`. |
| Changes to the code have no effect | Rebuild (`npm run build` in `server/` and `extension/`), then reload the extension in `chrome://extensions`. |
| Setup script can't find Codex | Codex is not installed, or its config is not at `~/.codex/config.toml`. Use the manual steps instead. |

## Test pages

```bash
cd server && npm run fixtures     # http://127.0.0.1:8787/
```

Sprout blocks local and private network addresses by default. To use the test pages, open the Sprout dashboard and turn on **Allow local addresses** under Settings. The setup check shows a warning while it is on. Turn it off again when you are done.

## Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `SPROUT_HOME` | `~/.sprout` | Where the host writes its session secret. Mostly for tests. |
| `SPROUT_PIPE` | `\\.\pipe\sprout-<user>` (Windows), `~/.sprout/run/sprout.sock` | The pipe between servers and the host. Mostly for tests. |

## Security notes for setup

- Nothing listens on a network port. Servers reach the host through a local pipe, and both sides prove they hold the per-session secret in `~/.sprout/session` (HMAC, the secret never crosses the pipe).
- The host only accepts the Sprout extension (`allowed_origins` pins its id).
- Your Codex config may hold other API keys. Do not share or commit it.
