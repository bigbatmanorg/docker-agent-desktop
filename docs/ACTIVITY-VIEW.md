# Compact activity view — specification

Feature specification of the compact activity view (built in the 0.5 cycle). Asked for by the user on
2026-12-04 as an approved product requirement; the UX reference is Kilo Desktop (section 3). This
file is the precise spec.

Status: **done** (2026-12-04).

## 1. Goal

A long autonomous turn currently produces one timeline row per reasoning block, tool call, notice
and delegation. The chat reads like an execution log. In the compact view the chat reads like a
conversation: user messages and the assistant's answers as they are, and the work in between as
a few compact, semantic lines ("Read 8 files", "Ran 3 commands", "12 tools used") that open, level
by level, down to the existing tool card with all its details.

It is a **presentation change only**. Nothing about what runs, what is asked, what is stored,
exported, searched, branched or counted changes.

## 2. What exists today (findings, read at commit `11c37dd`)

- **Data.** `RunState` (`src/client/reducer.ts`) turns docker-agent events into `TimelineItem`s:
  `user`, `assistant` (`text`, `reasoning`, `done`, `messageId`), `tool` (`toolCallId`, `name`,
  `category` from the tool definition, `definition.annotations`, `argsText`/`args`/`argsValid`,
  `output` (live, bounded at `MAX_TOOL_OUTPUT_CHARS`), `response`, `isError`, `status` ∈
  `streaming-args | awaiting-approval | approved | rejected | running | done | error | retracted |
  blocked`), `elicitation`, `delegation` (`childSessionId`, `childAgent`, `running|completed`),
  `notice` (`info|warning|error`, `eventType`), `shell`, `unknown`, `gap`. Items are replaced by
  a new object when they change and appended otherwise; `id` is a local, never-reused id
  (`r<n>-<seq>` live, `h<n>` from history, positional per load).
- **History** (`src/client/history.ts`): stored messages become the same item kinds. An assistant
  message yields one `assistant` item (text and/or reasoning) followed by one `tool` item per tool
  call; results are joined by `tool_call_id`; calls with no stored result become `error` with
  "(no result stored …)". There are no `delegation`, `notice` (except orphan tool results),
  `elicitation` or approval items in history. `receivedAt` is the stored `created_at` or 0
  (never fabricated).
- **What the chat shows** (`visibleItems`, `src/stores/conversations.ts`): history plus the items
  of the live turn and of up to `MAX_PAST_STATES` earlier live turns of this window, until the
  history is reloaded (then live ids are replaced by history ids).
- **Rendering** (`src/ui/chat/ConversationView.tsx`): `groupDelegations` moves the items of each
  delegated child session under its `delegation` item; the remaining items are rows of one
  TanStack virtualizer (`getItemKey` = item id, `measureElement`, `overscan: 8`, estimate 80 px).
  Follow-latest: a scroll position within 60 px of the bottom sets `follow`; while it is set every
  change scrolls to the last row; otherwise "Jump to latest" shows. Store updates are batched per
  animation frame (`bump` in `conversations.ts`).
- **Rows** (`src/ui/chat/TimelineItems.tsx`): `TimelineRow` (memo, inside `RowErrorBoundary`)
  switches on the kind. `ToolItem` is a card with name, agent, attribution badge, read-only /
  destructive badges and a status badge, opening to arguments (`ToolArgs`: shell command, file
  write, edit diff, JSON), blocked message, live output and result (`Bounded`, 20 000 chars then
  "Show all", Copy). `AssistantItem` shows a "Reasoning (N chars)" toggle and the Markdown text.
  `DelegationItem` is an open-by-default dashed box with its child rows.
- **Expansion state today** is component state (`useState`) in `ToolItem`, `AssistantItem` and
  `DelegationItem`: it is lost when the virtualizer unmounts the row and when history reloads.
- **Things the user must act on live outside the timeline**: `ApprovalPanel` (one per pending
  approval, with keyboard shortcuts), `IterationLimitPanel`, the "runtime stopped" bar,
  `entry.lastError`. Elicitations (`ElicitationCard`) are timeline rows.
- **docker-agent facts used here** (v1.168.1 source):
  - Tool definitions carry a `category`; built-in values include `filesystem`, `shell`, `fetch`,
    `open_url`, `todo`, `tasks`, `plan`, `memory`, `skills`, `transfer`, `handoff`,
    `user_prompt`, `think`, `lsp`, `background_jobs`, `mcp`, `mcp_catalog`, `api`, `openapi`
    (`grep Category: pkg/tools`). Every MCP tool has `category: "mcp"` (`pkg/tools/mcp/mcp.go`).
  - Built-in tool names: filesystem `read_file`, `read_multiple_files`, `edit_file`,
    `write_file`, `directory_tree`, `list_directory`, `search_files_content`,
    `create_directory`, `remove_directory` (`pkg/tools/builtin/filesystem/types`); `shell`;
    `fetch`; `open_url`; todo `create_todo(s)`, `update_todos`, `list_todos`; memory
    `add_memory`, `get_memories`, `search_memories`, `update_memory`, `delete_memory`; skills
    `read_skill`, `read_skill_file`, `run_skill`; `transfer_task`; `handoff`; `user_prompt`;
    `think`; LSP `lsp_*`; git `git_*`.
  - **Tool calls of one model batch run in parallel**; only confirmations are serialized
    (`pkg/runtime/toolexec/dispatcher.go` `Process`). So several tool items of one group can be
    `running` at once and finish in any order.
  - Stored messages have `created_at` (`pkg/chat/chat.go`); live items have only local arrival
    times. docker-agent sends no duration per tool or per turn.

## 3. Kilo Desktop: what was studied and what Docker Agent takes

Reference: `Kilo-Org/kilo-desktop`, see section 3.1 for the revision and licence. Files:
`plugins/chat/src/web/tools/{activity-grouping.ts, activity-group.tsx, tool-categories.ts,
delegation-group.tsx}`, `plugins/chat/src/web/thread/messages.tsx` and their tests.

### 3.1 Revision and licence

Read on 2026-12-04 at commit `ed1209e6ad4e96957326ae570c32f13ea4a55094` (2026-12-03), source
only; nothing from it was built or run, and the app was not run locally. **Licence: Open Core
Ventures Source Available License 1.0** (`LICENSE.md`), not an open-source licence. **No Kilo code
is copied into Docker Agent**: only the design principles below are taken; Docker Agent's code is written from this
spec. Kilo renders with assistant-ui (`MessagePrimitive.GroupedParts groupBy`), which Docker Agent does not
use and does not add.

### 3.2 What Kilo does (read in the code)

- **Classification** (`tool-categories.ts`): a lower-cased name table → 10 kinds (editing,
  writing, reading, searching, web, terminal, planning, asking, skill, subagent) plus `thinking`,
  `tools` (fallback) and `mcp:<server>` (name shaped `<server>_<tool>`). Lucide icons per kind.
- **Grouping** (`activity-grouping.ts`): only reasoning and tool calls enter a group; any visible
  text ends it; whitespace-only text and hidden lifecycle parts are transparent (they do not
  split). Subgroups are runs of consecutive parts of one kind (a kind coming back later is a new
  run). Runs of `task` (delegation) calls are their own group. Grouping is per assistant message,
  so a user message is always a boundary.
- **Keys** come from part order only, never from live status: `activity:<first index>`,
  `subgroup:<kind>:<first index>`, `tool:<id>`; the first index never changes while streaming.
- **Labels**: live "Reading N files", "Running <command>", "Thinking..."; settled "Read N files",
  "Ran …", "N searches", "Used N tools"; a group of several kinds settles to "N tools used"
  (thinking not counted). File counts use distinct files when known.
- **Live header**: an icon stack of one circle per subgroup, the **last 5** with "+N" in front,
  only the active circle coloured with a spinning ring; then the active subgroup's live label;
  then a chevron. While streaming the group shows only the **active subgroup** (reasoning in a
  bottom-pinned box capped at `max-h-64`); earlier subgroups are hidden until the user opens the
  group.
- **Current activity**: the last running / waiting subgroup, with a ratchet: it only moves
  forward, never back to an earlier subgroup that still reports running (test "never moves the
  active subgroup back to an earlier stale-running tool").
- **Settling**: `AUTO_COLLAPSE_DELAY = 1600` ms, 200 ms height transitions; the finished
  subgroup's done label ("Ran pnpm test") stays on the header for 1600 ms, then the header shows
  the summary ("N tools used"). Reduced motion removes the transitions and the shimmer.
- **Manual state**: any user toggle (open or closed) disables the automatic open/close for that
  disclosure; opening a row opens its subgroup and group. State is an in-memory `Map` per message
  kept at thread level so it survives remounts; nothing is written to disk.
- **One element**: a group keeps one element tree in every state, so rows never remount.
- **Single item**: a group of one subgroup has no outer header ("would force a second expand");
  one read / skill / plan / question is a single line without disclosure.
- **Permissions and questions** are shown in place of the composer; the group owning the pending
  call is forced open at the owning subgroup.
- **Errors**: rows show a red icon; a **collapsed group shows no error marker** (Docker Agent differs:
  section 4.7).
- **Delegation**: child sessions open in a side pane; their tools are not shown inline (Docker Agent
  differs: it keeps its inline delegation tree, section 4.9). More than 5 delegation rows show
  "+N more", except running, waiting or failed rows, which always stay visible.
- **Turn fold**: once the turn has ended, everything before the last non-empty text folds into
  "Worked for 42s" (or "Worked", "You stopped after 42s", "You stopped this response"); duration
  = the message's completion time − the user message's creation time. The fold collapses once,
  one frame after the turn ends, and not at all if the user has a disclosure open.
- **Accessibility**: disclosures are buttons with `aria-expanded`; the settled trigger has an
  `aria-label` with the full label while the animated text is `aria-hidden`; icons are
  `aria-hidden`; status lines use `role="status"`; native keyboard behaviour only.
- **Performance**: group components are `React.memo`; Kilo uses its own windowing (mount within
  1.5 viewports, placeholders of the last measured height), not TanStack.

### 3.3 What Docker Agent takes, and where it differs

Taken: the three levels; "visible text ends a group, empty things do not"; runs of one category
as subgroups; order-based stable keys; the last-5 icon stack with "+N"; showing only the active
subgroup while live; the forward-only current activity; 1600 ms hold and 200 ms transitions;
manual state that wins and survives remounts, in memory only; no outer header for a single
subgroup; the turn fold rules and labels; the accessibility pattern.

Different in Docker Agent, on purpose: categories come from docker-agent's tool names and `category`
field (section 4.2), not Kilo's names; MCP tools are `generic` (docker-agent tool names do not
carry a reliable server prefix); a collapsed group **shows failures and waiting approvals**
(requirement); delegations stay inline as today; approvals stay in Docker Agent's `ApprovalPanel` under
the timeline; the reasoning box and grouping run on Docker Agent's `TimelineItem`s and TanStack Virtual;
todo calls are not hidden (Docker Agent's todo chip is in the header, the calls stay accessible).

## 4. Design

### 4.1 Pipeline

```
docker-agent events → RunState.items (live)      ┐
stored messages     → historyToItems (history)    ├→ visibleItems(entry)            (unchanged)
                                                   ┘      │
                         detailed mode: groupDelegations → TimelineRow rows          (unchanged)
                         compact mode:  groupDelegations → projectActivity() → rows  (new)
```

`projectActivity` is a **pure function** in a new file `src/client/activity.ts` (plain Node, no
React, no Neutralino), so it is unit-tested like `history.ts`. It never mutates or drops items:
every input item appears in exactly one output row (test: the multiset of item ids in, equals the
multiset out). Export, search, branching, usage, the approval panels and the raw event log keep
reading `visibleItems` / `RunState` as today.

### 4.2 Classification (`classify(item) → Category`)

Deterministic, from the tool name first, then the definition's `category`, then the fallback. No
model call, no guessing from arguments.

| Category | Icon (lucide) | Tool names | Tool `category` |
|---|---|---|---|
| `thinking` | `Brain` | `think`; also the reasoning of an `assistant` item | `think` |
| `read` | `FileText` | `read_file`, `read_multiple_files`, `read_skill_file`* | — |
| `search` | `Search` | `search_files_content`, `lsp_references`, `lsp_workspace_symbols`, `lsp_document_symbols`, `lsp_definition`, `lsp_implementations` | `lsp` |
| `explore` | `FolderTree` | `directory_tree`, `list_directory` | — |
| `edit` | `FilePen` | `edit_file`, `lsp_rename`, `lsp_format`, `lsp_code_actions` | — |
| `create` | `FilePlus` | `write_file`, `create_directory` | — |
| `delete` | `FileX` | `remove_directory` | — |
| `command` | `Terminal` | `shell`, `run_background_job` and the other `*_background_job(s)` | `shell`, `background_jobs` |
| `web` | `Globe` | `fetch`, `open_url` | `fetch`, `open_url` |
| `plan` | `ListTodo` | todo, tasks and plan tools | `todo`, `tasks`, `plan` |
| `skill` | `BookOpen` | `read_skill`, `run_skill` | `skills` |
| `memory` | `Database` | the five memory tools | `memory` |
| `delegate` | `GitBranch` | `transfer_task`, `handoff`, `run_background_agent` and the other background-agent tools; `delegation` items | `transfer`, `handoff` |
| `ask` | `MessageCircleQuestion` | `user_prompt` | `user_prompt` |
| `generic` | `Wrench` | everything else, including every MCP tool (`category: "mcp"`), `git_*`, `lsp_hover`, `lsp_diagnostics`, unknown names | anything else |

\* `read_skill_file` is `read` (it reads a file of a skill). The exact table lives in
`src/client/activity.ts` with a unit test per row; a tool missing from it is `generic`.

Labels never use the raw tool name in the collapsed line. The expanded individual activity always
shows the raw name (section 4.6).

### 4.3 Grouping

Input: the top-level items of one session after `groupDelegations` (and, recursively, the items
of each delegated child). Output: a list of rows:

```ts
type Row =
  | { kind: 'item'; key: string; item: TimelineItem }                 // rendered as today
  | { kind: 'text'; key: string; item: AssistantItem }                // assistant text only (Markdown)
  | { kind: 'activity'; key: string; group: ActivityGroup }
  | { kind: 'fold'; key: string; turn: FoldedTurn };                   // section 4.8, optional

interface ActivityGroup {
  key: string;                 // stable, section 4.5
  sessionId: string | null;
  agent: string | null;
  subgroups: ActivitySubgroup[];
  entries: Activity[];         // all members in order (reasoning, tools, delegations, info notices)
  state: 'live' | 'settled';
  running: number;             // members not yet terminal
  failed: number;              // error | rejected | blocked members, and shell results that report a failure (section 6)
  waiting: number;             // awaiting-approval members
}
interface ActivitySubgroup { key: string; category: Category; entries: Activity[] }
type Activity =
  | { kind: 'reasoning'; key: string; item: AssistantItem }          // the reasoning part only
  | { kind: 'tool'; key: string; item: ToolItem; category: Category }
  | { kind: 'delegation'; key: string; item: DelegationItem }
  | { kind: 'note'; key: string; item: NoticeItem };                 // info notices, not counted
```

**Group members** (join the open group, or open one):
- `tool` items (any status, including `retracted`, which is shown but not counted);
- the reasoning of an `assistant` item (as a `reasoning` activity);
- `delegation` items (category `delegate`; their child items are projected inside them);
- `notice` items of level `info` except `agent_switching` (structural events such as hook, MCP
  init and RAG progress, compaction): kept in the group's history, never counted, never iconised.

**Boundaries** (close the open group; the item becomes its own row):
- a `user` item;
- assistant **text**: an `assistant` item with non-empty `text` (after trim) is split: its
  reasoning (if any) joins the open group as the group's last member, then its text becomes a
  `text` row, then the next activity opens a new group. One item, two rows, nothing lost or
  duplicated (keys `…:reasoning` and `…:text`);
- a change of `sessionId` or of `agent` between two members (team members taking turns, an
  `agent_switching` notice, which stays a visible row);
- `notice` items of level `warning` or `error`, `gap`, `unknown`, `shell` and `elicitation`
  items: always their own visible row (attention, section 4.7);
- the end of a turn: a `user` item always follows, so no extra rule. Items of different turns,
  folders, chats or agents can never share a group because a group only ever holds consecutive
  items of one session and one agent.

**Not boundaries:** an `assistant` item with empty text and empty reasoning (a placeholder while
the model starts, or a stored message with tool calls only) is dropped from the rows **only while
it is empty** and does not split the group; once text arrives, it becomes a boundary as above
(test 5, 6). `parts` of an assistant item (generated media) make it a `text` row.

**Subgroups:** consecutive members of one group with the same category form a subgroup. Reasoning
is category `thinking`. `note` members attach to the preceding subgroup (or the next, when first)
and never start one. A `delegation` item always forms its own subgroup (one per child), labelled
"Delegated to <agent>".

**Detailed mode** skips `projectActivity`: rows are today's rows, unchanged.

### 4.4 Labels and the compact line

All counts are of tool members (and delegations) of the group or subgroup; reasoning counts as
"Thinking" only. Plurals: "1 file" / "N files".

| Category | Live (some member running) | Settled |
|---|---|---|
| thinking | Thinking… | Thought |
| read | Reading N file(s)… | Read N file(s) |
| search | Searching the codebase… | N search(es) |
| explore | Exploring directories… | Explored N director(y/ies) |
| edit | Editing N file(s)… | Edited N file(s) |
| create | Creating N file(s)… | Created N file(s) |
| delete | Removing… | Removed N item(s) |
| command | Running a command… / Running N commands… | Ran N command(s) |
| web | Browsing the web… | N web request(s) |
| plan | Updating the plan… | Updated the plan |
| skill | Reading a skill… | Used N skill(s) |
| memory | Using memory… | Used memory N time(s) |
| delegate | Delegating to <agent>… | Delegated to <agent> (several: "Delegated N tasks") |
| ask | Asking you… | Asked you |
| generic | Using <N> tool(s)… | Used N tool(s) |

"N files" counts tool calls, not distinct paths, unless the arguments parse and every call names a
`path` (then distinct paths). It never claims success: a settled subgroup with failures reads
"Read 8 files · 2 failed".

**Group line (collapsed):**
- One category in the group → the subgroup label ("Read 8 files").
- Several categories → settled: "N tools used" (reasoning-only members do not count; a group of
  only reasoning reads "Thought"); live: the label of the **current activity** (below).
- Left of the label: one small circle icon per **subgroup**, the **last 5**, slightly
  overlapping, with "+N" in front for earlier ones. Only the current subgroup's circle is
  coloured (with a spinning ring while it runs); the others are muted. Width is bounded by the 5
  icons and the label; it never grows with the number of calls.
- Status at the right: a spinner while `running > 0`; a warning icon and "Waiting for approval"
  while `waiting > 0`; a red `CircleX` and "N failed" while `failed > 0` (also when collapsed and
  settled); the disclosure chevron.

**Current subgroup** (live): the **last** subgroup (in timeline order) that has a member that is
not terminal, with Kilo's ratchet: it only moves forward, never back to an earlier subgroup whose
member still reports running. Its live label is the group label. With several members running
(a parallel batch, section 2), the label counts them ("Running 2 commands…"); when running members
are in more than one subgroup, the label adds the rest: "Reading 2 files… · 1 more running". A
member finishing never makes the header show a finished state while another member still runs
(test 8). Late events of an earlier member update that member's row and the group's counts only.
A settled group is never reopened by late events.

**Live body** (under the header while the group is live, without a click; Kilo's "active subgroup
only"): only the current subgroup is shown. For `thinking` the streaming reasoning in a box
capped at 16 rem, pinned to the bottom, plain text; for `command` the member line and the last
10 lines of live `output` (plain text); for other categories the member lines of that subgroup
(tool name, short target, status). Earlier subgroups are not shown until the user opens the group.

### 4.5 Identity and expansion state

Keys must not change while a group streams, on remount, or when the live items of a turn are
replaced by history items after "Reload history":

- item key: `tool` → `t:<sessionId>:<toolCallId>`; `assistant` with `messageId` →
  `m:<messageId>`; `delegation` → `d:<childSessionId>`; others → the item `id`.
- group key = `g:` + the key of its **first** member (it never changes: members are only
  appended; a split keeps the first part's key). Subgroup key = group key + `/` + key of its first
  member. Text row key = item key + `:text`.

Live keys and history keys agree for tools (the `toolCallId` is the stored one); for assistant
items they agree only when the live event carried a `message_id` (to be checked in step 1). Where
they do not agree, expansion state of that group resets on history reload: acceptable, write it
down in the test.

Expansion state lives in a small zustand store `src/stores/activity-view.ts`:
`expanded: Record<chatId, Record<key, boolean>>` (`true` open, `false` closed by the user, absent
= automatic). Not persisted. Entries of a chat are dropped when the chat is evicted, deleted or
removed with its folder (hook into `evict` and the delete paths). Rows read their own key's value
with a selector, so a click re-renders one row. Every disclosure that today uses `useState`
(`ToolItem`, the reasoning toggle, `DelegationItem`, `UnknownItem`) takes an optional
`expandedKey` and uses the store when given; detailed mode keeps local state.

### 4.6 Disclosure levels

1. **Group line** (collapsed): icons, label, status. Click / Enter / Space toggles.
2. **Group open**: one line per subgroup (icon, label, status, chevron). A subgroup of one member
   is shown directly as level 3 (no extra chevron). Info notes are shown as small muted lines.
3. **Subgroup open**: one line per member: for a tool the raw tool name in mono, a short target
   (path, command or URL from the parsed arguments, truncated, plain text; nothing when the
   arguments do not parse), the agent, and the status badge; for reasoning "Reasoning (N chars)".
4. **Member open**: the existing `ToolItem` body (arguments via `ToolArgs`, blocked message, live
   output, result, Copy, read-only / destructive badges, attribution badge, error text), the
   existing reasoning text, or the existing `DelegationItem` whose child items are themselves
   projected (section 4.9). Bounded output, "Show all" and "(oldest output dropped)" are unchanged;
   nothing claims to recover output that the runtime or `MAX_TOOL_OUTPUT_CHARS` dropped.

A group with exactly one member and no reasoning renders as level 3 directly (no group chevron).
A group with one subgroup has no outer header: the subgroup is the group's disclosure (no second
click for "1 subgroup"). A single `read`, `skill`, `plan` or `ask` member whose call succeeded is a
plain line without a chevron only when its body would add nothing beyond the line; otherwise it
keeps the chevron (when unsure, keep it: details must stay reachable).

### 4.7 Automatic opening and collapsing; attention

State per group: `live` (some member not terminal **and** the chat's turn is active) → `settling`
(all members terminal, timer running) → `collapsed`. Terminal statuses: `done`, `error`,
`rejected`, `retracted`, `blocked`; `assistant.done`; `delegation.completed`; when the turn is no
longer active every member counts as terminal (a stopped or disconnected turn leaves its group
settled, with the members' own statuses shown).

- **Live**: header plus the live body of the current subgroup (4.4). The group is not opened to
  its full history automatically.
- **Settling**: when all members are terminal, the header shows the done label of the last
  subgroup ("Ran 3 commands") for **1600 ms**, then the live body collapses with a **200 ms**
  height/opacity transition and the header switches to the summary ("12 tools used"); the
  accessible name changes once (the `aria-label` carries the label, animated text is
  `aria-hidden`). Starting values from Kilo; confirm in the GUI check that the last label is
  readable and nothing jumps. A new member during the delay cancels it.
- A group is one element tree in every state (live, settling, collapsed, open) so its rows never
  remount on a state change.
- **Groups loaded from history** or already settled when first rendered start collapsed, without
  animation.
- `prefers-reduced-motion: reduce` → no transitions, collapse immediately after the delay.
- **Manual wins**: once the user opened or closed a group, subgroup or member (store value
  present), automatic rules never change it — not when other members start or finish, not on
  stream updates, not on remount. Clicking the header of a live group pins it open (stored
  `true`). Opening a member also stores its subgroup and group as open.
- Setting "Collapse finished activity" off → settled groups stay as they are at settle time
  (collapsed line) but the settle timer and animation are skipped; nothing auto-opens.

**Attention is never hidden:**
- Pending approvals keep their `ApprovalPanel` under the timeline (unchanged, same keys, same
  focus rules); the group containing the call shows "Waiting for approval" with a warning icon
  and, when the user opens it, the member is pre-opened (store default for that member).
- Elicitations, warning and error notices, gaps, unknown events and user shell commands are never
  group members (section 4.3), so they are always visible rows.
- A group with failed members shows "N failed" in its collapsed line; the failed members are
  pre-opened when the user opens the group (as `ToolItem` does today for `error`).
- Iteration-limit panel, runtime-stopped bar, `lastError`, run status badge: unchanged.
- Grouping never decides whether a tool runs; approval decisions keep going through the
  existing store actions.

### 4.8 Completed-turn fold (optional, off by default)

With "Fold finished turns" on, a finished turn (a `user` item up to the next `user` item, whose
turn is not active) shows:

```
You: <message>
[▸ Worked for 42s]          ← one fold row; opens to the turn's groups and text rows
Assistant: <final answer>   ← always visible
```

- Folded: every activity group and every `text` row except the turn's **last** `text` row of
  the root session. Never folded: the `user` item (with attachments), the final text, warning and
  error notices, gaps, unknown items, elicitations, and any item that is not terminal.
  From milestone 14 (`docs/GENERATIVE-UI.md`): also never a `text` row holding an OpenUI block
  with an enabled action or unsent form values.
- Duration: from the `user` item's `receivedAt` to the `receivedAt` of the turn's last item,
  only when both are non-zero and come from the same clock (both live, or both stored
  `created_at`); otherwise the label is "Show activity". Rounded: "<1s", "Ns", "Nm Ns". Never
  estimated. A turn the user stopped reads "Stopped after 42s" (or "Show activity").
- The fold closes once, when the turn ends, and only if the user has no disclosure of that turn
  open; a remount does not replay it (Kilo's rule). Turns loaded from history start folded.
- A turn with no activity and one text row is not folded. The fold's open state uses the same
  store (key `f:` + the user item's key).

### 4.9 Delegation

`groupDelegations` stays as it is. In compact mode, a `delegation` item is a member of the
parent's group (subgroup "Delegated to <agent>"); opening it shows the existing `DelegationItem`
header and, inside, `projectActivity` applied to that child's items, so each sub-agent has its own
groups, labels and attention rules. Parent and child members are never in one group (different
`sessionId`). Live, a running delegation counts as a running member of the parent's group; the
parent's current-activity label reads "Delegating to <agent>…".

History has no `delegation` items: a sub-agent's stored messages, if the history contains them,
are items with another `agent`, so they form their own groups by the agent boundary (to be
checked in step 1, written down either way).

A subgroup with more than 5 delegations shows the last 5 and "+N more", except that running and
failed ones are always shown (Kilo's rule).

The `transfer_task` tool item and the `delegation` item it causes both belong to `delegate`;
the label counts delegations when there are any, else the tool calls, so one delegation is not
shown as two.

### 4.10 Dedicated renderers of other milestones

Milestone 4 (shared memory) adds a "Remembered: …" line for memory tools; milestone 5 (todo
list) adds a header chip; milestone 12 (skills) shows skill use. In compact mode these tools are
normal group members (categories `memory`, `plan`, `skill`): their dedicated rendering is the
member body (level 4) — not a second, separate row. The todo chip in the header is not a
timeline row and is unaffected. Milestone 8's Events tab (raw events) and Usage are unaffected.

### 4.11 Settings

`settings.json` gains one object, validated like the rest (`src/stores/settings.ts`; unknown or
invalid values fall back to the defaults):

```json
"chatView": { "mode": "compact", "collapse": true, "foldTurns": false }
```

UI: a "View" menu (icon button, `Rows3`) in the chat header next to Export: "Compact" /
"Detailed" (radio), "Collapse finished activity" (check), "Fold finished turns" (check). Global
for the window, saved at once, no runtime restart, no change to chat data. Switching mode keeps
the scroll position on the same item when it is on screen (the row containing it), else follows
the latest.

### 4.12 Performance, virtualization and scrolling

- `projectActivity` is O(n) over the visible items and runs in a `useMemo` on `[all]` (the same
  trigger as `groupDelegations` today, at most once per animation frame). Measure it in step 8
  with 5 000 tool items; add an incremental cache **only** if it takes more than 4 ms on the
  Linux machine.
- Row components are memoised on the identity of the items they hold: a group row re-renders when
  one of its items' object changes (the reducer replaces changed items), not when another group
  changes. Implement with a `memo` comparison of the `entries` item references.
- The streaming reasoning and output of a member re-render only that group row.
- One virtual row per `Row`; expansion changes its height; `measureElement` (ResizeObserver)
  re-measures. Groups expanded to level 4 can be tall: the `Bounded` limits still apply, and a
  subgroup open to level 3 with more than 50 members shows the first 50 and "Show N more".
- Scroll anchoring: while `follow` is off, a row above the viewport that changes height must not
  move what the user reads. Check TanStack's adjustment (`shouldAdjustScrollPositionOnItemSizeChange`)
  in step 8 and set it explicitly; live activity never scrolls a user who is reading older rows.
  `follow` and "Jump to latest" keep their current rules; a collapse at the bottom while
  following keeps the bottom in view.
- Presentation state is dropped with its chat (section 4.5).

## 5. Risks and edge cases

- **Live/history key mismatch** for assistant items without `message_id` live (4.5): expansion
  resets on reload; covered by a test that states it.
- **Orphan tool results** in history (`notice` `tool_result`) are info notices: they become notes
  of the group, not counted; test it.
- **Malformed arguments** (`argsValid: false`) or unexpected types: classification uses only the
  name and category; the short target is omitted; the body shows the raw text as today.
- **Very many categories** in one group: 5 icons and "+N".
- **A turn stopped** mid-group: the group settles with the members' statuses (`running` items in
  a stopped turn are shown as they are; history later marks them "(no result stored …)").
- **Status `unknown` / `disconnected`** runs: groups settle (turn not active); the gap row and
  run badge stay visible.
- **Sub-agent events without `session_id`** are attributed `inferred` / `uncorrelated` by the
  reducer; uncorrelated items (`sessionId: null`) never join a group of another session; the
  attribution badge stays on the member.
- **Duplicates**: a group must never hold an item that is also a row (test: ids unique across
  rows).

## 6. Open questions, answered in step 1

Answered with the real docker-agent on `[[activity]]` (`test/integration/activity.test.ts`;
details in `docs/DOCKER-AGENT-FACTS.md` "Activity view"):

1. Yes: every live assistant message of the root session carried `message_id`, the same as in
   history, so `m:<messageId>` keys survive "Reload history".
2. Yes: history holds the sub-agent's messages after the `transfer_task` call with `agent_name`
   "helper" (in Docker Agent's history items under the chat's session id), so they form their own groups by
   the agent boundary.
3. `created_at` is the time the message was added, to the second. "Worked for" uses two times of
   the same kind only (section 4.8), so a turn of under a second reads "<1s" from history.
4. Locally yes: all `tool_call` events of a batch came before any response, and not in the model's
   order. On a CI runner a response came earlier (0.7.0); the interleaving depends on timing, and
   the view counts running members in any order.

One finding changed the design (section 4.3, "failed"): a failing `shell` command is a normal
result (`is_error: false`) whose text starts with `Error executing command:` (or `Command timed
out after`, `Command cancelled`), possibly after a `[shell-hint]` paragraph. Such a `shell` member
counts as failed.
