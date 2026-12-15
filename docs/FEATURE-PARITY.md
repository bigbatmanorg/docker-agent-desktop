# Feature parity with the Docker Agent CLI (engine v1.168.1)

Status words: **GUI** (works in the desktop, with the evidence named), **CLI fallback** (use the
official `docker-agent` CLI; the desktop does not offer it), **Partial**, **Unsupported**,
**Excluded** (deliberately out of scope). Evidence is in `docs/LOCAL-VERIFICATION.md` (updated 2026-12-10).
Rows marked "(Windows too)" were also checked on Windows Server 2022; the others on Linux only.

| Capability | Status | Evidence / note |
|---|---|---|
| Chat: streaming, reasoning, titles, usage | GUI (Windows too) | Real model through the LiteLLM gateway on three machines; integration suite |
| Tool approvals (approve once / reject / always) | GUI (Windows too) | GUI: write_file only after approval |
| Stop a running turn | GUI | GUI: `[[slow]]` stopped, state "stopped" |
| History, reopen after restart, branching | GUI (Windows too) | GUI reopen after upgrade; integration `chats.test.ts` |
| OpenUI rendering in chat | GUI | Real model, table rendered (final pass); integration `openui.test.ts` |
| Project config discovery (yaml > yml > hcl, folder only) | GUI | CLI probe + unit tests + GUI (yaml) |
| Explicit YAML/HCL file in place, relative prompt files | GUI | GUI: `add_prompt_files` reached the model; HCL via `serve api` probe |
| Trust before loading native config; re-ask on change | GUI | GUI screenshots 16, 25, 26 |
| CLI `default` alias as fallback | GUI (local file aliases) | Helper probe against real `alias list --json`; unit tests. Not driven in the GUI with a real alias |
| Registry (OCI) aliases and refs | CLI fallback | Docker Agent loads only local files; inspector says so |
| Alias options (`--yolo`, `--model`, `--safety`) | Unsupported | Never adopted; yolo would bypass approvals |
| CLI built-in `default` agent | Partial | `serve api default` works in the engine, but Docker Agent uses its bundled agents in that place |
| Flavors (`--flavor`) | CLI fallback | Not exposed in the desktop |
| Shared `~/.config/cagent` (providers, keys, default model, agents) | GUI, on by default | Merged without touching the user's entries; integration test runs every agent by alias on v1.168.1 and v1.171.0; app window with an empty home folder. Sign-ins (ChatGPT and others) are not shared |
| One engine for the app and the CLI | GUI (Linux), Windows not run | Unit tests on real folders; app window installed the plugin and launcher |
| Skills, MCP, MCP OAuth | GUI (inherited) | Integration `skills`, `mcp` tests; not re-checked by hand |
| Hooks from native config | Partial | Engine runs them; trust prompt guards; no hook-specific GUI check |
| Sandbox (`--sandbox`, kits), cloud sandbox | CLI fallback | Not exposed |
| `board`, `eval`, `share`, `plans`, `new` | CLI fallback | Not exposed |
| Background service (independent runs, Runs view) | GUI, opt-in (Windows too) | Close the window mid-run, approve later, reattach; crash marks runs interrupted. Steering inside a running turn not checked by hand |
| Durable checkpoint / crash continuation | Unsupported | Runs become `interrupted`; never replayed |
| Embedded terminal (PTY) and editor | Unsupported | Not shipped; use your own terminal and editor |
| Legacy script tools (builder `tool`/`group` changes) | Excluded | Apply refuses them; helper has no execution route |
| Canvas, generated apps | Excluded | `npm run check:scope` |
