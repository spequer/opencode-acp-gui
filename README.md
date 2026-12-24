# opencode-acp-gui

A composer status pill and controls popover for ACP agent sessions in OpenCode 2.6 Desktop. It is a Psychoscript
GUI plugin (`gui/plugin.toml` + `gui/init.js`, no build step) and works with two ACP providers.

## Quick install

Paste this into OpenCode and let your agent set it up:

> Add `{ "package": "opencode-acp-gui" }` to the `plugins` array in my global `~/.config/opencode/opencode.jsonc`, then confirm it loaded in `~/.local/share/opencode/log/opencode.log`.

## opencode-antigravity-plugin (`antigravity-acp/*` models)

Works with the published [opencode-antigravity-plugin](https://github.com/AnotiaWang/opencode-antigravity-acp).
That plugin ships its Desktop GUI as a legacy Electron `.cjs` bundle, which OpenCode 2.6 refuses to load
("legacy Electron .cjs GUI bundle is no longer supported"). This plugin brings the GUI back over the plugin's own
`antigravity-acp` RPC.

- **Pill:** `ACP · <mode> · Connected / Running · ctx% / Starting... / Cooldown / Error`. Showing it starts agy
  for the session ahead of the first turn.
- **Popover:** context window bar, approval mode, Pure ACP / + Code Mode, MCP passthrough mode and per-server
  selection, 5h / weekly quota bars with reset countdowns, Reset session, Reload models.
- **Palette commands:** `Antigravity ACP: Reset Session`, `Antigravity ACP: Reload Models`.

```jsonc
"plugins": [
  { "package": "opencode-antigravity-plugin" },
  { "package": "opencode-acp-gui" }
]
```

## opencode-acp-provider (`acp-*/*` models: Claude Code, Codex, Grok, ...)

Needs the `acp-provider` RPC, which is not in a published opencode-acp-provider release yet. It is proposed
upstream in [armedi/opencode-acp-provider#5](https://github.com/armedi/opencode-acp-provider/pull/5); until it lands,
install the provider from the `local` branch of the fork, which also carries image/PDF attachments, token usage
reporting and session modes:

```jsonc
"plugins": [
  { "package": "github:spequer/opencode-acp-provider#local", "options": { "reportUsage": true, "servers": [ /* ... */ ] } },
  { "package": "opencode-acp-gui" }
]
```

- **Pill:** `<agent> · <mode> · Running · ctx`, for example `Claude Code · Plan Mode · 42k/200k (21%)`.
- **Popover:** context window bar and the agent's session modes. Picking a mode switches the live ACP session and
  keeps it for sessions the conversation opens later; `/<server>:mode` does the same from the prompt.

With a provider build that lacks the RPC, the pill for `acp-*` sessions stays at `ACP`; the antigravity part is
unaffected.

## Notes

- Desktop asks once to trust the `server-write` capability, which the RPC calls need.
- Development: `npm install`, then `npm run typecheck` checks `gui/init.js` against the
  `@opencode/plugin` gui-experimental typings.
