# opencode-agy-gui

OpenCode 2.6 Desktop GUI for [opencode-antigravity-plugin](https://github.com/AnotiaWang/opencode-antigravity-acp).
That plugin ships its Desktop GUI as a legacy Electron `.cjs` bundle, which OpenCode 2.6 refuses to load. This
Psychoscript plugin (`gui/plugin.toml` + `gui/init.js`, no build step) brings it back by calling the plugin's
server-side RPC (`antigravity-acp`):

- Composer pill on sessions using an `antigravity-acp/*` model: `ACP · <mode> · Connected / Running · ctx% / Starting... / Cooldown / Error`.
  Showing it starts agy for the session ahead of the first turn.
- Pill popover: context window bar, approval mode, Pure ACP / + Code Mode, MCP passthrough mode and per-server
  selection, 5h / weekly quota bars with reset countdowns, Reset session, Reload models.
- Palette commands: `Antigravity ACP: Reset Session`, `Antigravity ACP: Reload Models`.

Install next to `opencode-antigravity-plugin` in `opencode.jsonc`:

```jsonc
"plugins": [
  { "package": "opencode-antigravity-plugin" },
  { "package": "C:/Users/yt.chiu/work/opencode-agy-gui" }
]
```

Typecheck: `tsc -p tsconfig.json` (uses the `@opencode/plugin` gui-experimental typings).
