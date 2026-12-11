# sprout-browser

Give any MCP client your real, logged-in Chrome, with permissions you grant per site.

```bash
npx sprout-browser setup
```

Setup installs Sprout in `~/.sprout`, registers the Chrome native host for your
user, and adds Sprout to the MCP clients it finds (Claude Code, Claude Desktop,
Codex, Cursor, OpenCode, VS Code) after you say yes. Then load the extension:
open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and
pick `~/.sprout/extension`. Restart your client.

Needs Node 22+ and Chrome 120+. To update, run `npx sprout-browser@latest setup`.

Sprout is pre-alpha. Read the security model before using it on real accounts:
<https://github.com/Troppy2/Sprout#security-model>
