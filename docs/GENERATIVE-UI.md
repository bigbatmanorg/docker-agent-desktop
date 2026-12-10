# Generative UI in conversations (OpenUI) — specification

Feature specification of OpenUI in chat (built in the 0.5 cycle). Asked for by the user on
2026-12-04 as an approved product direction: **Docker Agent becomes a generative UI-first agent
interface.** The built-in agents present structured, visual and interactive answers with OpenUI
inside the normal conversation; ordinary text and Markdown keep working everywhere, and custom
agents keep working exactly as before. This file is the precise spec.

Status: **done**. Step 1 results are in section 17.

## 1. Goal and boundaries

The conversation itself becomes a rich interface: when the built-in `assistant` or the `team`
lead answers "How is my server doing?", "Compare these libraries" or "What are my options?", it
proactively answers with metrics, tables, charts, findings, steps and forms, mixed with short
explanatory text, without the user asking for a chart. Short replies, confirmations, progress
notes and source code stay plain text or Markdown. Useful presentation, not maximum decoration.

In scope (milestone 14): rendering OpenUI Lang blocks inside assistant messages, mixed with
Markdown, while streaming and from history; a Docker Agent component registry; instructions for the
built-in agents generated from that registry; local interactions, forms and explicit
conversation actions; raw source inspection; error containment; search, export and history
compatibility; settings; checks on Linux and Windows and with local models.

Out of scope (recorded in section 14 as later extensions of the same foundation): persistent
artifacts, dashboards and their editing, generated applications, live data bindings and refresh
(`Query`, `Mutation`, `@Run`), MCP tools called from components, scripting, any extra service.
Generated applications (the former Canvas) are excluded from this product. Blocks in chat stay as
described here, without tools.

Two independent switches, never mixed up:
- **Rendering capability** (the app): any assistant message from any agent that contains an
  explicitly framed OpenUI block (section 5) is rendered.
- **Agent knowledge** (the instructions): only Docker Agent's own built-in user-facing agents are told
  about OpenUI (section 8). Custom agents are not changed.

## 2. What exists in Docker Agent (read at commit `b82147f`)

- **Assistant text** arrives as `agent_choice` deltas appended to `assistant.text`
  (`src/client/reducer.ts`); store updates are batched per animation frame
  (`src/stores/conversations.ts`); history gives the same `assistant` items with `done: true`
  (`src/client/history.ts`). The stored message content is the only copy of the reply.
- **Rendering**: `AssistantItem` (`src/ui/chat/TimelineItems.tsx`) renders `item.text` with
  `Markdown` (`src/ui/Markdown.tsx`): react-markdown 10 + remark-gfm + rehype-sanitize,
  `skipHtml`, images replaced by text, links routed through `openLink` (system browser, through
  `docker-agent-desktop-bridge open`), code highlighted by highlight.js turned into React nodes (no
  `dangerouslySetInnerHTML`). Each row is in `RowErrorBoundary`; rows are TanStack-virtualised
  (`ConversationView.tsx`). Milestone 13 (planned) adds `text` rows for assistant text in the
  compact view; they render through the same component.
- **Search** (`src/client/search.ts`) lower-cases `content` and text parts of user and assistant
  messages; **export** (`src/client/export.ts`) writes assistant text verbatim as Markdown;
  **Copy message** copies `item.text`.
- **Security boundary**: the page has full native access (`neutralino.config.json`:
  `enableNativeAPI`, `nativeAllowList` with `os.*` and `filesystem.*`, `injectGlobals: true`).
  **Any script that runs in the page can run commands and read or write files.** The CSP
  (`resources/index.html`) is `default-src 'self'; script-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:* …; object-src
  'none'; base-uri 'none'; form-action 'none'`. This CSP is not changed by this milestone.
- **Built-in agents** (`resources/agents/`): `assistant.yaml` (one agent, `root`) and
  `team.yaml` (`root` lead with sub-agents `coder`, `reviewer`, `researcher`). User-facing:
  `assistant/root` and `team/root`. The sub-agents report to the lead and never talk to the user.
  Milestone 4 (in progress at the time of writing) adds the memory toolset to both files.
- **Staging** (`src/runtime/staging.ts` `stageAgents`): built-in files are fetched from the app
  (`/agents/<name>.yaml`) and written into `projects/<key>/agents-<pid>/` together with the
  winning global and project files; a file of the same name in a later layer replaces the
  built-in one completely.
- **Theme**: Tailwind 4 with shadcn-style CSS variables in `src/ui/styles.css`, `.dark` class
  from `prefers-color-scheme` (`src/main.tsx`), `settings.theme`.
- **Versions** (`package.json`): react / react-dom 19.3.1, zustand 5.1.0, @tanstack/react-virtual
  3.14.31, react-markdown 10.1.0, rehype-sanitize 6.0.0, lucide-react 1.86.0, Radix packages,
  Tailwind 4.3.5, esbuild 0.28.2 (`--target=es2022`, IIFE), TypeScript 5.6+, Neutralino 6.11.0.
  Linux webview: WebKitGTK 4.1 (2.54.3 on the development machine); Windows: WebView2.

## 3. docker-agent facts used (v1.168.1 source)

- `instruction_file` (string or list) inlines files into an agent's instruction at load time;
  paths must be **relative and inside the config file's folder** (`filepath.IsLocal`, read through
  `os.OpenRoot`, no `..`, no absolute paths, no symlink escape), several files are joined with a
  blank line, and it is **mutually exclusive with `instruction`** (`pkg/config/config.go`
  `resolveInstructionFiles`, `readInstructionFiles`).
- The agents folder loader reads only `.yaml`, `.yml` and `.hcl` files and skips sub-folders
  (`pkg/config/sources/sources.go` `resolveDirectory`), so other files in the staged folder are
  not agents.
- `add_prompt_files` searches the working folder upwards and the home folder
  (`pkg/hooks/builtins/add_prompt_files.go`): unusable for text shipped with Docker Agent.
- `instruction` may also be a list of strings, joined by a blank line (`joinInstructionList`).
- Instructions are read when the runtime loads the agents, so a change needs a runtime restart
  (as every agent change in Docker Agent today).

## 4. OpenUI: what was investigated

Read on 2026-12-04: `thesysdev/openui` at commit `54e8cacb929dae1b3f57867369ff85a7a154ecca`
(2026-12-03), its docs sources (`docs/content/docs/…`, the source of openui.com; the live site
was not fetched), and the npm packages, installed in a scratch folder with `--ignore-scripts`
(never into Docker Agent). Facts marked **[run]** were run in Node; the rest were read in code.

| Package | Version | Licence | Needs | Peers |
|---|---|---|---|---|
| `@openuidev/lang-core` | 1.2.0 | MIT | `ci-info` | `zod ^3.25 \|\| ^4`, MCP SDK (optional) |
| `@openuidev/react-lang` | 1.2.0 | MIT | lang-core, `@openuidev/devtools` 0.3.1, `@openuidev/observability` 0.0.4 | `zod`, `react *`, `react-dom *` (optional) |
| `@openuidev/react-ui` | 0.20.3 | MIT | ~15 Radix packages, react-markdown + remark-math + rehype-katex, react-syntax-highlighter, d3-scale/shape/selection, lucide-react ^0.562, @tanstack/react-table, react-day-picker, date-fns, lodash-es, `@openuidev/react-components` (goober CSS-in-JS) | `react ^18.3.1 \|\| ^19`, **`zustand ^4.5.5`**, **`@openuidev/react-headless` (required)** |
| `@openuidev/react-headless` | 0.20.3 | MIT | chat thread state, AG-UI adapters | `zustand ^4.5.5` |

Findings:

1. **Language.** One statement per line, `name = Expression`; `root = …` is the entry;
   components are `TypeName(args)` with **positional arguments only**, in the order of the
   component's zod props (named arguments "silently break"); strings, numbers, arrays, objects,
   references (forward references allowed), `$state` variables, `@Action(...)` calls, operators.
2. **Renderer** (`<Renderer>` in react-lang): props `response`, `library`, `isStreaming`,
   `onAction`, `onStateUpdate`, `initialState`, `onParseResult`, `onError`, `toolProvider`,
   `queryLoader`. A streaming parser caches completed statements and re-parses only the tail
   when the same string grows; partial input renders what is complete (`meta.incomplete`).
   Unknown components (`unknown-component`) are dropped and the rest renders [run]; wrong
   arguments give `type-mismatch` / `missing-required` / `excess-args`; a parser crash gives
   `parse-exception` and renders nothing; each element has an error boundary that keeps the last
   good output. Without `onError` errors go to `console.warn`.
3. **Mixing with text.** There is **no official inline renderer**. The prompt generator's
   `inlineMode: true` tells the model to wrap OpenUI in ```` ```openui-lang ```` fences with text
   around them; the host splits the text. lang-core's internal `stripFences` (not exported) joins
   **every** fenced block of any language into the program and drops the prose; a ```` ```ts ````
   block with `foo = bar(2)` is parsed as OpenUI [run]. OpenUI's own chat UI shows a message
   either wholly as UI or wholly as Markdown. **So Docker Agent does its own, stricter splitting (section
   5) and never uses `stripFences`.**
4. **Library and prompt.** `createLibrary({components, componentGroups, functions, actions,
   root})`, `defineComponent({name, props: zod v4 object, description, component})`;
   `library.prompt(options)` generates the system prompt (options: `preamble`, `additionalRules`,
   `examples`, `inlineMode`, `tools`, `toolCalls`, `bindings`, `builtinFunctions`, `editMode`).
   It runs in plain Node without a DOM [run]. Sizes of the generated prompt [run]: the full
   `openuiLibrary` (83 components) with its options **36 143 chars (~9 000 tokens)**, inline mode
   37 103, without options 28 804; the chat library 53 382.
5. **Components** (`openuiLibrary`, root `Stack`): layout Stack, Tabs/TabItem,
   Accordion/AccordionItem, Steps/StepsItem, Carousel, Separator, Modal; content Card,
   CardHeader, TextContent, MarkDownRenderer, Callout, TextCallout, Image, ImageBlock,
   ImageGallery, CodeBlock, InlineHeader; data TagBlock/Tag, Icon, EntityList, ListBlock/ListItem,
   Table/Col, EditableTable; charts BarChart, LineChart, AreaChart, HorizontalBarChart, RadarChart,
   Series, PieChart, RadialChart, Slice, SingleStackedBarChart, ScatterChart/ScatterSeries/Point;
   forms Form, FormControl, Label, Input, TextArea, Select/SelectItem, DatePicker, Slider,
   CheckBoxGroup/Item, RadioGroup/Item, SwitchGroup/Item, Chips/ChipItem, OptionCards/OptionCard;
   actions Button, Buttons, IconButton; several card-block and metric-indicator components.
   Charts are custom SVG on d3-scale / d3-shape (no recharts).
6. **Actions and state.** Built-in actions `@ToAssistant(message, context?)` →
   `continue_conversation` and `@OpenUrl(url)` → `open_url`; local `@Set`, `@Reset`; data
   `@Run`, `Query`, `Mutation` (need a `toolProvider`). **The renderer itself never sends or
   opens anything**: every action reaches the host's `onAction({type, params,
   humanFriendlyMessage, formState, formName})`. Form and `$state` values live in a store per
   `<Renderer>` instance and are **lost on unmount** unless the host saves them from
   `onStateUpdate` and passes them back as `initialState`. Only `Query` runs without a click, and
   only with a `toolProvider`.
7. **Security of the code.** No `eval`, `new Function`, `dangerouslySetInnerHTML`,
   `XMLHttpRequest`, `sendBeacon`, WebSocket or remote fonts in the @openuidev dist files; goober
   writes `innerHTML = " "` into its own `<style>` tag (harmless). react-lang mounts
   `@openuidev/devtools` into the page **when `process.env.NODE_ENV === "development"`**;
   with `NODE_ENV` defined as `"production"` it is not in the bundle [run]. In react-ui:
   Markdown components use react-markdown **without rehype-sanitize**, links are
   `target="_blank"`, image components render any model URL, citations load Google favicons,
   the Icon component dynamically imports any lucide icon, and the OpenUIChat path calls
   `window.open` unchecked (not reached with a host `onAction`).
8. **Telemetry.** `@openuidev/lang-core` has a **`postinstall` script that sends an install
   event to PostHog by default** (through a CloudFront URL) and writes
   `~/.config/openui/telemetry.json`; it is off only with `OPENUI_TELEMETRY_DISABLED` or
   `DO_NOT_TRACK` set, or when scripts are not run. Runtime telemetry is opt-in, Node-only, and
   absent from a production browser bundle [run: no PostHog host or key in the bundle].
9. **Size.** A production esbuild bundle of `<Renderer>` + the full `openuiLibrary` is
   **3.3 MB minified, 947 KB gzip** (bare React 218 KB): react-ui and lucide ~950 KB (lucide's
   dynamic icon map alone 689 KB), refractor 589 KB, zod 445 KB, KaTeX 263 KB,
   react-syntax-highlighter 174 KB, lang-core 81 KB.
10. **Browser features**: `:has()`, `@container`, `color-mix()`, `oklch()`, ResizeObserver, Intl,
    `crypto.randomUUID` (secure context; Neutralino's `http://localhost` counts). All available in
    WebKitGTK 2.40+ and WebView2 (to confirm in the GUI checks).
11. **Not needed**: `react-headless` (chat thread state), `browser-bundle`, `server`, the
    gateway and cloud options, devtools, observability.

## 5. Response framing (deterministic)

Docker Agent uses OpenUI's own inline convention, made strict:

- A block is a fenced code block whose **opening line is exactly** ```` ```openui-lang ````
  (three backticks, the tag, optional trailing spaces), **at column 0**, **not inside another
  fenced block**, closed by a line of exactly three backticks at column 0 (trailing spaces
  allowed). Tilde fences and longer backtick fences never open a block.
- The splitter tracks every other fence (```` ``` ````, ```` ```` ````, `~~~`, with any tag) so
  that an `openui-lang` fence nested inside a four-backtick or tilde fence stays code. Fences
  inside list items or block quotes (indented or prefixed lines) are not blocks.
- Everything outside blocks is Markdown, rendered by the existing `Markdown` component.
- **Examples stay code**: the instructions tell the agents to show OpenUI source they explain
  with the tag `openui-example` (or a four-backtick fence); those render as code blocks. A custom
  agent that writes ```` ```openui-lang ```` gets rendering; the "Source" toggle shows the text.
- **Streaming**: an opened, not yet closed block at the end of the text is a streaming block
  (`isStreaming` true). When the message is done (`assistant.done`, history, stopped turn) an
  unterminated block is rendered as far as it parses, marked "Incomplete interface", with its
  source available.
- Nothing else is interpreted as OpenUI: no `root =` detection in prose, no unlabelled fences.
- Output: `splitResponse(text) → Segment[]`, `Segment = {kind: 'markdown', text} | {kind:
  'openui', source, closed: boolean, index}` in `src/client/openui-split.ts` (plain Node, unit
  tested). Pure, O(length), no regex backtracking over the whole text.
- Versioning: the tag is OpenUI's own; the language version is the pinned react-lang major (1).
  If a future OpenUI major changes the language, the spec decides then whether to add a Docker Agent tag;
  no desktop-specific framing exists now.

## 6. Component registry

`src/openui/` (new folder; the only place that imports `@openuidev/react-lang`):

- `registry.ts` — **the single source of truth**: for each component its name, zod props (positional
  order), description and group, plus the allowed actions. Plain TypeScript without React, so
  Node can import it for prompt generation and tests.
- `components.tsx` — the React implementation of each registered component, attached with
  `defineComponent` / `createLibrary`.
- `Renderer.tsx` — Docker Agent's wrapper around `<Renderer>` (limits, error handling, state, actions,
  source toggle).
- `prompt.ts` — builds the instruction text from the registry (`library.prompt({inlineMode:
  true, preamble, additionalRules, examples})`).

**Which implementation of the components: B, decided by the user on 2026-12-04.** A is kept here
only as the reason and as a possible later swap (section 14); milestone 14 does not use react-ui.

- **A. Depend on `@openuidev/react-ui`** (not chosen). Would need a released version that accepts zustand 5 in its
  peer range and does not require `react-headless`, **and** the bundle growth stays inside the
  budget below. As of 0.20.3 it does not (`zustand ^4.5.5`; `npm install` fails with ERESOLVE
  next to Docker Agent's zustand 5.1.0). Docker Agent does not downgrade zustand and does not install with
  `--legacy-peer-deps` or `overrides`.
- **B. Docker Agent implementations under OpenUI's names (chosen).** Depend only on
  `@openuidev/react-lang` and `@openuidev/lang-core` (peers: `react`, `zod`, no zustand). Define
  the selected components with **the same names, the same positional props and descriptions as
  `openuiLibrary`** (read from react-ui 0.20.3's source, MIT, attribution in the file header), so
  the model sees OpenUI's language unchanged and a later switch to A is a swap of implementations.
  Implement them with what Docker Agent already has: Tailwind tokens, Radix (tabs, select, switch), lucide (static imports only), the existing sanitized `Markdown` and `CodeBlock`.
  Charts: port react-ui's SVG chart code (MIT) with `d3-scale` and `d3-shape` (two small new
  dependencies, ~25 KB) or plain SVG math if that is smaller; no chart library.
- Not acceptable: copying react-ui wholesale into Docker Agent.

**Selected components** (the "Docker Agent library"; root `Stack`). Chosen for usefulness, safety and a
short prompt; step 1 measures the prompt and step 9 the generation quality, and components are
added only with evidence:

| Group | Components |
|---|---|
| Layout | Stack, Card, CardHeader, Separator, Tabs, TabItem, Accordion, AccordionItem, Steps, StepsItem |
| Text | TextContent (sanitized Markdown via Docker Agent's `Markdown`), Callout, CodeBlock (Docker Agent's highlight.js `CodeBlock`) |
| Data | Table, Col, TagBlock, Tag, ListBlock, ListItem |
| Charts | BarChart, HorizontalBarChart, LineChart, AreaChart, Series, PieChart, Slice, RadarChart |
| Forms | Form, FormControl, Label, Input, TextArea, Select, SelectItem, DatePicker (native `<input type="date">`), Slider, CheckBoxGroup, CheckBoxItem, RadioGroup, RadioItem, SwitchGroup, SwitchItem |
| Actions | Buttons, Button |
| Docker Agent additions (gaps in `openuiLibrary`) | `Metric(label, value, unit?, change?, status?)`, `KeyValue(items)`, `Progress(label, value, max?, status?)`, `Finding(severity, title, location?, detail?)` |

Not exposed: Image, ImageBlock, ImageGallery, Carousel, ImageText* (remote images; CSP blocks
them anyway), Modal (focus traps over the app), Icon (dynamic import of every lucide icon,
689 KB), EditableTable, Chips, OptionCards (add later with evidence), MarkDownRenderer (TextContent
covers it), the card-block family, ScatterChart, RadialChart, SingleStackedBarChart, follow-up
components of the chat library (Buttons with `@ToAssistant` cover follow-ups), `Query`,
`Mutation`, `@Run`.

Each Docker Agent addition is defined with `defineComponent` exactly like upstream ones and appears in the
generated prompt; nothing else about them is special. Future Docker Agent components (git history,
monitoring, SQL results, …) are added the same way, each in its own milestone.

**Budget**: the instruction text for the Docker Agent library ≤ 4 000 tokens (chars/4) including the
policy; `resources/js/main.js` (release) grows by ≤ 600 KB minified. Step 1 measures both; if a
budget cannot be met, record it and reduce the component list before going on.

## 7. Rendering

`ResponseText` (new, `src/ui/chat/ResponseText.tsx`) replaces the direct `Markdown` call in
`AssistantItem` (and in milestone 13's `text` rows): it splits the text (section 5, memoised on
`text`) and renders each segment — Markdown segments with `Markdown`, OpenUI segments with
`OpenUIBlock`. Plain text and Markdown replies take the same path with one Markdown segment, so
their output is unchanged (snapshot test).

`OpenUIBlock` (`src/openui/Renderer.tsx`):

- Key: response key (milestone 13: `m:<messageId>`, else the item id) + `#` + block index. The
  block index only grows while streaming, so blocks keep their identity.
- Passes `source`, `isStreaming = !closed && !item.done`, the Docker Agent library, `onAction`,
  `onStateUpdate`, `initialState`, `onError`.
- **Limits** (checked on the parse result before rendering, and on the source): source ≤ 100 000
  chars per block, ≤ 20 blocks per message, ≤ 2 000 elements and depth ≤ 24 per block, table
  rows ≤ 500 rendered (then "N more rows" and the source), chart points ≤ 1 000 per series.
  Over a limit: no rendering, a notice "This interface is too large to show" and the source.
- **Errors**: `onError` collects the errors of the last parse; unknown components and invalid
  props render the rest with a small "1 part could not be shown" note that opens the list of
  errors; `parse-exception` or an empty result after `done` shows "This interface could not be
  shown" with the error list and the source. The block is inside its own error boundary; a
  crash never affects the message's other segments or other rows. Nothing is logged to
  `console.warn` unseen: errors are shown on the block.
- **Source**: every block has a small "Source" toggle (shows the fenced text in `CodeBlock`) and a
  "Copy source" button; the message's Copy button copies the original text unchanged.
- **Theme**: components use Docker Agent's CSS variables, so light and dark follow `settings.theme`
  automatically; no OpenUI CSS file, no ThemeProvider, no fonts. (Option A would have needed to
  map Docker Agent's variables onto `--openui-*` in one CSS block.)
- **Links**: every link in a component (Markdown in TextContent, `@OpenUrl`) goes through
  `openLink` (`src/ui/links.tsx`), exactly as links in replies; never `target="_blank"`, never
  `window.open`.
- **Plain mode** (setting, section 12): a block renders as its text projection (section 11) with
  the "Source" toggle, no components, no actions.
- **Performance**: the split runs once per text change of that item (a frame at most);
  `<Renderer>`'s streaming parser re-parses only the tail of the growing block; finished blocks
  get a stable `source` string and are memoised. Charts render once per data change. Virtual
  rows are re-measured by the virtualizer's ResizeObserver; follow-latest and scroll anchoring
  rules of milestone 13 apply unchanged.

## 8. Instructions for the built-in agents

Two texts, kept apart:
- `resources/agents/_desktop/presentation.md` — the **behaviour policy** (when and why), hand-written,
  based on the user's policy text (section 9).
- `resources/agents/_desktop/openui-lang.md` — the **language reference** (how), **generated** from
  the registry by `npm run gen:openui` (`scripts/gen-openui-prompt.mjs`, text in
  `src/openui/prompt.ts`): Docker Agent's preamble (blocks in ```` ```openui-lang ```` fences, examples in
  ```` ```openui-example ````), OpenUI's reference **without** `inlineMode`, three Docker Agent examples,
  rules (no Image, Query, `$variables`; positional arguments). Committed; a unit test regenerates
  it in memory and fails when the file differs ("run npm run gen:openui"), so the registry and the
  instructions cannot drift. Why not inline mode (step 5): OpenUI's inline-mode text is written
  for editing an existing dashboard and tells the model that questions get text only, which
  contradicts the presentation policy; the fence rule it adds is in Docker Agent's preamble instead.
  Size with the policy: 15 946 characters, ~3 990 tokens (budget 4 000).

Delivery, with docker-agent's `instruction_file` (section 3):
- The built-in **user-facing** agents (`assistant/root`, `team/root`) change from `instruction:`
  to `instruction_file: [_desktop/<role>.md, _desktop/openui-lang.md, _desktop/presentation.md]` (policy
  last, after the reference; section 16); their
  current instruction text moves unchanged into `_desktop/assistant.md` and `_desktop/team-lead.md`.
  Tools, sub-agents, memory and every other field stay as they are.
- `coder`, `reviewer`, `researcher` keep their inline `instruction` and get no OpenUI text: they
  report plain findings to the lead, who chooses the presentation.
- `stageAgents` writes the `_desktop/` files (fetched like the built-in YAML files) into the staged
  folder **every time**, whatever layer wins. docker-agent ignores them as agents (sub-folder).
- **Custom agents are not touched**: global, project and customized copies are copied as today.
  A file that replaces `assistant.yaml` gets no OpenUI text because of its name; only a file
  whose own text lists `_desktop/…` files gets them (copies made with "Customize" after this
  milestone do; copies made before do not change). This is visible in the YAML.
- `docker-agent-desktop-bridge check-agent` resolves `instruction_file` in the check folder: the Agents screen
  writes the `_desktop/` files next to the candidate before checking (step 5).
- **Instructions off** (setting): staging writes `_desktop/presentation.md` with a two-line plain
  Markdown policy and `_desktop/openui-lang.md` empty, then the folders' runtimes restart through the
  existing guarded restart ("a turn is running" question). Rendering is unaffected.
- The Agents screen shows, under a built-in agent's YAML, the instruction files it references
  (read-only).

## 9. Presentation policy (basis of `presentation.md`)

The user's policy, adapted to the syntax (final wording in step 5, intent unchanged):

> You operate inside Docker Agent, a generative UI-first agent interface. OpenUI is your primary response
> presentation language. Whenever information can be communicated effectively through
> structured, visual or interactive components, answer with OpenUI blocks (```` ```openui-lang ````
> fences, as the language reference below describes), with short explanatory Markdown before,
> between or after them. Choose components proactively by meaning — do not wait to be asked for
> a table, chart, dashboard or form.
>
> Use components for technical explanations, data and statistics, comparisons,
> recommendations, analysis and research, project status, system information, test results, code
> reviews, findings and warnings, implementation progress, configuration options, forms and
> questionnaires, choices, and structured reports. Use plain Markdown for short replies, brief
> progress messages, simple confirmations and ordinary source code.
>
> Keep layouts compact and coherent: no redundant containers, decoration, deep nesting or
> repeated information. Every value shown must come from what you observed, a tool result or the
> user; mark estimates as estimates and write "unknown" when you do not know. Never invent
> metrics, statuses or findings to fill a layout.
>
> When you need input, prefer a Form or Buttons with `@ToAssistant`; the user's answer arrives
> as their next message. Components cannot run tools, open files or change anything; use your
> normal tools, which ask for approval as usual. To show OpenUI source as an example, use an
> ```` ```openui-example ```` fence.

## 10. Actions and interaction

Allowed action types (anything else is ignored and shown as an error on the block):
- **Local** (inside the block, no model call): `@Set`, `@Reset`, form input, tabs, accordions,
  sliders, selections. No request is made for any of them.
- **`continue_conversation`** (`@ToAssistant`): sends a **user message** to the chat the block
  belongs to, through the existing `send` of the conversations store. Text: the action's message,
  then, when a form is attached, one line per field `- <label or name>: <value>` (values as
  shown, files never). The message appears in the timeline like any typed message.
- **`open_url`** (`@OpenUrl`): `openLink` (http/https through `docker-agent-desktop-bridge open`; other schemes
  copied), as for links.
- **Copy** in components: `copyText` (the platform clipboard), as today.

Rules:
- The chat is fixed when the block is rendered (`sessionId` of the item and the item's folder),
  never "the selected chat". If the chat or its folder no longer exists, the button shows an error
  toast and sends nothing.
- **A turn is running** in that chat: the action is disabled with the hint "The agent is
  working"; no hidden queueing.
- **The block is not in the latest assistant reply** of the chat, or the app restarted since it
  was rendered: the action does not send; it puts the text into the chat's composer for the
  user to send (no surprise sends from old replies).
- **Duplicates**: after a send, the block's actions are disabled and show "Sent"; the state is kept
  in the presentation store for the session; after a restart the rule above (composer) applies.
  A double click sends once (the store flips before the send starts).
- **Invalid or missing required form fields**: the button stays enabled, clicking shows the
  field errors and sends nothing.
- Generated UI can never approve or reject a tool call, answer an elicitation, change settings,
  or run anything; approvals stay in `ApprovalPanel`.

Form state: `onStateUpdate` snapshots go into a small zustand store
`src/stores/openui-state.ts`, keyed chat → block key, passed back as `initialState` on remount
(virtualization, activity group toggling, mode switches). In memory only; dropped with the chat
(eviction, delete), like milestone 13's expansion state (the same store may hold both if
milestone 13 is done first).

## 11. Search, export, history, accounting

- **Text projection** `openuiText(source) → string` (`src/client/openui-text.ts`, plain Node, uses
  lang-core's tokenizer/parser): the string literals of the block in document order, one per
  line, table cells joined with " | ". Deterministic; no component names, no syntax.
- **Search**: `sessionText` uses the Markdown segments as they are plus the projection of each
  block, so a search finds words shown in an interface and does not match `Stack(`.
- **Export (Markdown)**: Markdown segments verbatim; each block as its projection, followed by
  `<details><summary>Interface (OpenUI source)</summary>` and the original fence. The export
  stays readable without OpenUI and keeps the source.
- **Copy message**: the original text. **History**: unchanged; reloaded replies render the same
  way. **Branching, attachments, attribution, usage**: unchanged. The instructions add tokens to
  every turn of the built-in agents; the usage label shows the real numbers.
- No migration: nothing stored changes.

## 12. Settings

`settings.json` gains `"genUi": { "render": "rich", "instructions": true }`:
- `render`: `"rich"` (default) renders blocks; `"plain"` shows projections and source only
  (compatibility mode). No restart.
- `instructions`: `true` (default) gives the built-in agents the OpenUI instructions; `false`
  stages the plain policy (section 8) and restarts runtimes through the guarded restart.
- UI: in milestone 13's chat "View" menu: "Interfaces: Rich / Plain"; in the Agents screen,
  "Built-in agents use generated interfaces" (switch, with the restart question). Source
  inspection is per block, not a setting. No per-model options.

## 13. Security boundary (summary and checks)

- Allowlist: only registered components render; only the action types of section 10 are handled.
- No arbitrary script or HTML: no `dangerouslySetInnerHTML`, Markdown inside components goes
  through Docker Agent's sanitized `Markdown`; the CSP stays as it is (a test reads `index.html` and fails
  on any change to it in this milestone).
- No native access from components: `src/openui/` must not import `src/platform/` except
  `clipboard` and `links` through the existing UI helpers (lint-style unit test on imports).
- No network: no `toolProvider`, no `Query`/`Mutation`/`@Run`, no images; CSP blocks remote
  loads anyway. GUI check: zero non-local requests while rendering the fixtures (WebKit network
  log / DevTools in the dev build).
- No telemetry: `.npmrc` / CI and `README` "Development" set `OPENUI_TELEMETRY_DISABLED=1` and
  `DO_NOT_TRACK=1` for every `npm install`/`npm ci` (or `ignore-scripts` if the build passes
  without install scripts on both systems — decided in step 1); the release bundle is checked to
  contain no PostHog host, `phc_` key or devtools; both bundle scripts define
  `process.env.NODE_ENV`.
- Limits of section 7 against large or deeply nested input; a fuzz test feeds random and
  truncated sources to the parser and renderer (jsdom) without a crash or a hang > 1 s.

## 14. Later extensions (not in milestone 14)

Excluded from this product: persistent artifacts, dashboards, generated applications and
data-connected components (the former Canvas). Possible later extensions inside chat: specialised Docker Agent components (git history,
repository analytics, SQL results, monitoring, topology, project views); opt-in OpenUI
instructions for custom agents (a "Use Docker Agent interfaces" switch that adds the `_desktop/` files to a
user's agent through the Agents screen); option A (react-ui) if its peers allow it.

## 15. Risks and open questions

1. **Model reliability**: positional arguments and a ~4 000-token reference may be too much for
   small local models (section 16 has the first measurements). Mitigation: the component subset,
   examples, plain fallback, the instructions switch.
2. **Effort of option B** (chosen by the user): ~45 components to implement; bounded by reusing Docker Agent's kit and porting
   chart math. A later switch to react-ui stays possible because names and props match.
3. **zod in the bundle** (~445 KB with the full v4; react-lang requires v4 schemas). Step 1
   measures whether `zod/mini` or `zod/v4-mini` is accepted.
4. **Activity view (milestone 13)**: text rows with blocks are boundaries (they are text). The
   completed-turn fold must never hide a block that has an enabled action or unsent form values;
   the final reply stays visible. Check against the implemented milestone 13 in step 7.
5. **Streaming jitter**: a growing table or chart re-lays out on each frame; if measured frames
   exceed 50 ms, render charts only when their statement is complete.
6. Open: does `@ToAssistant` with `formState` carry labels or only field names (label lookup
   through the registry if not)? Is the `onError` list complete for invalid props in all
   components? Answer in step 1.

## 16. First real-model measurements (planning probe)

A first probe on 2026-12-04, **not** the milestone's model check (step 9 does that properly).
Setup: the development endpoint (`.work/dev-llm.env`), models `brain` and `evilbrain`; system
prompt = a five-line version of the section 9 policy + OpenUI's generated reference in inline
mode, either the full `openuiLibrary` (37 103 chars) or a 41-component subset close to section 6
built with `createLibrary` (13 144 chars, no Docker Agent additions, no Docker Agent examples); three user
questions (compare three databases; configure a backup job, ask what you need; "thanks, that's
all"); one run each, temperature 0.3, `max_tokens` 3000, non-streaming; blocks taken with the
section 5 rule and parsed with lang-core against the same library. Script and raw replies:
scratch folder of this planning session, not kept in the repository.

| Model | Prompt | Prompt tokens | Compare | Configure (form) | Thanks |
|---|---|---|---|---|---|
| brain | full | 9 781 | Markdown only, 857 out, 13 s | Markdown questions, 905 out, 11 s | plain, 74 out |
| brain | subset | 3 377 | 1 block, root Stack, 1 `type-mismatch`; 2 234 out, 25 s | 1 block, 2 `type-mismatch`; 2 796 out, 30 s | plain, 89 out |
| evilbrain | full | 9 781 | 1 block, valid; 1 366 out, 21 s | 1 block, 1 `excess-args`, cut off at 3 000 tokens | plain, 490 out |
| evilbrain | subset | 3 377 | no content: 3 000 tokens spent before any text (reasoning) | same | same |

What it shows (one run each, so only indications):
- The short reply stayed plain in every case (good).
- With the **full** reference `brain` ignored OpenUI entirely; with the **subset** it used it.
  A shorter, desktop-specific reference and the policy's placement matter: keep the budget of
  section 6, put the policy after the reference, and include Docker Agent examples.
- Errors were argument errors (`type-mismatch`, `excess-args`), never unknown components: the
  positional-argument rule is the weak point; examples per component and error notes on the
  block (section 7) are needed, and step 9 must count them.
- **Replies with interfaces used 2.5–3× the output tokens and 2–3× the time** of the Markdown
  replies to the same question. The instructions add ~3 400 (subset) to ~9 800 (full) prompt
  tokens to every request. This cost is real; the plain fallback and the instructions switch
  (section 12) exist for it.
- A reasoning model can exhaust `max_tokens` before writing anything; long interfaces were cut
  off (`length`) — the "Incomplete interface" path of section 7 is a normal case, not an edge.


## 17. Step 1 results (2026-12-04)

- **Versions.** `@openuidev/react-lang` 1.2.0 and `@openuidev/lang-core` 1.2.0 (the latest 1.x)
  and `zod` 4.6.7, all exact. Peers: `zod ^3.25 || ^4`, `react *`, `react-dom *` (optional),
  `react-native *` and `@modelcontextprotocol/sdk` (optional, not installed). There is no zustand
  among them (option B). react-lang also installs `@openuidev/devtools` 0.3.1 (with its own
  lucide-react 0.575) and `@openuidev/observability` 0.0.4. Neither is in any bundle: devtools
  only loads when `NODE_ENV` is "development", and observability is 2.4 KB with no network code.
- **Telemetry.** Only `lang-core` has an install script, `postinstall.cjs`. It does nothing when
  `OPENUI_TELEMETRY_DISABLED` or `DO_NOT_TRACK` is truthy (`isTelemetryDisabled`). Decision:
  `.npmrc` has `ignore-scripts=true`, so no install script runs for anyone; CI sets both
  variables as well.
  - None of Docker Agent's install scripts is needed: esbuild, @parcel/watcher, bufferutil,
    utf-8-validate and es5-ext. A fresh `npm ci` without scripts was followed by typecheck, the
    unit suite and both bundles on Linux, and by esbuild and Tailwind on the Windows lab machine.
  - Proof: `npm ci --offline --foreground-scripts` with the variables set ran lang-core's
    postinstall under `strace -f -e trace=connect` with 0 AF_INET connections. A control showed
    that the trace does see Node's `fetch`. No `~/.config/openui/telemetry.json` was written on
    either system.
- **Bundle.** Both bundle scripts now go through `scripts/bundle.mjs` and define `NODE_ENV` as
  "production", the development bundle too, so devtools can never be included.
  - A proof of concept with `<Renderer>`, `createLibrary` and five components grew the release
    `main.js` by **560 KB**, and zod alone was 455 KB of it.
  - Of zod's share, 264 KB were its ~45 locale files. They stay in the bundle because lang-core
    imports zod's namespace objects (`import { z } from "zod/v4"`, `import * as z from
    "zod/v4/core"`).
  - `scripts/bundle.mjs` resolves zod's locale index to English only. The proof of concept then
    grows the bundle by **298 KB**. No PostHog host or `phc_` key is in the bundle.
- **`zod/mini`** brings nothing: lang-core imports classic zod (`zod/v4`) and calls `.optional()`
  on its own schemas, so the classic API is in the bundle either way. Docker Agent's registry uses
  `zod/v4`.
- **Open question 6.**
  - `@ToAssistant` carries `formState` as `{ <form name>: { <field name>: { value, componentType
    } } }`: field names, not labels. Docker Agent takes each field's label from the parse result (the
    `FormControl` whose input has that name).
  - Invalid props reach `onError` as `type-mismatch`, `missing-required` or `excess-args`
    (validated by lang-core for every component), and unknown components as
    `unknown-component`. Component-level problems such as an empty chart are Docker Agent's own notes.
- Generated prompt size and rendering in WebKitGTK and WebView2 are measured with the real
  registry (steps 3, 5 and 9) in the 0.5 cycle.
