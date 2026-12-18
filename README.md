# opencode-acp-gui

OpenCode 2.6 Desktop GUI (Psychoscript `gui/plugin.toml` + `gui/init.js`, no build step) for ACP agent sessions.
It adds a composer pill above sessions that use an ACP model, with a popover of controls.

## opencode-antigravity-plugin (`antigravity-acp/*` models)

That plugin ships its Desktop GUI as a legacy Electron `.cjs` bundle, which OpenCode 2.6 refuses to load. This
brings it back over the plugin's server-side RPC (`antigravity-acp`):

- Pill: `ACP · <mode> · Connected / Running · ctx% / Starting... / Cooldown / Error`. Showing it starts agy for the
  session ahead of the first turn.
- Popover: context window bar, approval mode, Pure ACP / + Code Mode, MCP passthrough mode and per-server
  selection, 5h / weekly quota bars with reset countdowns, Reset session, Reload models.
- Palette commands: `Antigravity ACP: Reset Session`, `Antigravity ACP: Reload Models`.

## opencode-acp-provider (`acp-*/*` models)

Needs an opencode-acp-provider build with the `acp-provider` RPC (spequer/opencode-acp-provider `local` branch).

- Pill: `<agent> · <mode> · Running · ctx` (for example `Claude Code · Plan Mode · 42k/200k (21%)`).
- Popover: context window bar and the agent's session modes; picking one switches the live ACP session and is kept
  for sessions the conversation opens later. `/<server>:mode` does the same from the prompt.

## Install

```jsonc
"plugins": [
  { "package": "opencode-antigravity-plugin" },
  { "package": "<path>/opencode-acp-gui" }
]
```

Desktop asks once to trust the `server-write` capability, which the RPC calls need.

Typecheck: `tsc -p tsconfig.json` (uses the `@opencode/plugin` gui-experimental typings).
