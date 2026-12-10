# Interfaces in replies (openui-lang)

Docker Agent renders openui-lang interfaces in your replies. Put each one in its own fence: a line that is exactly ```openui-lang, the program, and a line that is exactly ```. Text outside the fences is Markdown, so a reply can mix short Markdown with one or more blocks. Each block is a complete program that starts with `root = Stack(...)` and defines every name it uses; blocks do not share names. To show source without rendering it, use an ```openui-example fence.

## Syntax Rules

1. Each statement is on its own line: `identifier = Expression`
2. `root` is the entry point — every program must define `root = Stack(...)`
3. Expressions are: strings ("..."), numbers, booleans (true/false), null, arrays ([...]), objects ({...}), or component calls TypeName(arg1, arg2, ...)
4. Use references for readability: define `name = ...` on one line, then use `name` later
5. EVERY variable (except root) MUST be referenced by at least one other variable. Unreferenced variables are silently dropped and will NOT render. Always include defined variables in their parent's children/items array.
6. Arguments are POSITIONAL (order matters, not names). Write `SomeComp([children], "row", "l")` NOT `SomeComp([children], direction: "row", gap: "l")` — colon syntax is NOT supported and silently breaks
7. Optional arguments can be omitted from the end
- Strings use double quotes with backslash escaping

## Component Signatures

Arguments marked with ? are optional. Sub-components can be inline or referenced; prefer references for better streaming.
Props typed `ActionExpression` accept one @step, or Action([@steps...]) for several. See the Action section for available steps (@ToAssistant, @OpenUrl).
Props marked `$binding<type>` accept a `$variable` reference for two-way binding.

### Layout
Stack(children: any[], direction?: "row" | "column", gap?: "none" | "xs" | "s" | "m" | "l" | "xl" | "2xl", align?: "start" | "center" | "end" | "stretch" | "baseline", justify?: "start" | "center" | "end" | "between" | "around" | "evenly", wrap?: boolean) — Flex container. direction: "row"|"column" (default "column"). gap: "none"|"xs"|"s"|"m"|"l"|"xl"|"2xl" (default "m"). align: "start"|"center"|"end"|"stretch"|"baseline". justify: "start"|"center"|"end"|"between"|"around"|"evenly".
Card(children: (TextContent | CardHeader | Callout | CodeBlock | Separator | Table | TagBlock | ListBlock | Metric | KeyValue | Progress | Finding | BarChart | HorizontalBarChart | LineChart | AreaChart | PieChart | RadarChart | Form | Buttons | Steps | Tabs | Accordion | Stack)[], variant?: "card" | "sunk" | "clear", direction?: "row" | "column", gap?: "none" | "xs" | "s" | "m" | "l" | "xl" | "2xl", align?: "start" | "center" | "end" | "stretch" | "baseline", justify?: "start" | "center" | "end" | "between" | "around" | "evenly", wrap?: boolean) — Styled container. variant: "card" (default) | "sunk" | "clear". Accepts all Stack flex params (default: direction "column").
CardHeader(title?: string, subtitle?: string) — Header with optional title and subtitle
Separator(orientation?: "horizontal" | "vertical", decorative?: boolean) — Visual divider between content sections
Tabs(items: TabItem[]) — Tabbed container
TabItem(value: string, trigger: string, content: (TextContent | CardHeader | Callout | CodeBlock | Separator | Table | TagBlock | ListBlock | Metric | KeyValue | Progress | Finding | BarChart | HorizontalBarChart | LineChart | AreaChart | PieChart | RadarChart | Form | Buttons | Steps)[]) — value is unique id, trigger is tab label, content is array of components
Accordion(items: AccordionItem[]) — Collapsible sections
AccordionItem(value: string, trigger: string, content: (TextContent | CardHeader | Callout | CodeBlock | Separator | Table | TagBlock | ListBlock | Metric | KeyValue | Progress | Finding | BarChart | HorizontalBarChart | LineChart | AreaChart | PieChart | RadarChart | Form | Buttons | Steps)[]) — value is unique id, trigger is section title
Steps(items: StepsItem[]) — Step-by-step guide
StepsItem(title: string, details: string) — title and details text for one step
- Side by side: Stack([...], "row", "m", null, null, true).
- Use Tabs for alternative views and Accordion for details the user may skip.

### Text
TextContent(text: string, size?: "small" | "default" | "large" | "small-heavy" | "large-heavy") — Text block. Supports markdown. Optional size: "small" | "default" | "large" | "small-heavy" | "large-heavy".
Callout(variant: "info" | "warning" | "error" | "success" | "neutral", title: string, description: string, visible?: $binding<boolean>) — Callout banner. Optional visible is a reactive $boolean.
CodeBlock(language: string, codeString: string) — Syntax-highlighted code block

### Data
Table(columns: Col[]) — Data table — column-oriented. Each Col holds its own data array.
Col(label: string, data: any, type?: "string" | "number" | "action") — Column definition — holds label + data array
TagBlock(tags: string[], size?: "sm" | "md" | "lg") — tags is an array of strings; optional size sm | md | lg
Tag(text: string, icon?: any, size?: "sm" | "md" | "lg", variant?: "neutral" | "info" | "success" | "warning" | "danger") — Styled tag/badge with variant; icon is not supported in Docker Agent (pass null)
ListBlock(items: ListItem[], variant?: "number" | "image", size?: "default" | "small") — A numbered list of items. Each item can optionally have an action. size small renders a compact list.
ListItem(title: string, subtitle?: string, image?: {src: string, alt: string}, actionLabel?: string, action?: ActionExpression) — Item in a ListBlock — a title with an optional subtitle (image is not shown in Docker Agent; pass null). When action is provided, the item becomes clickable.
Metric(label: string, value: string, unit?: string, change?: string, status?: "neutral" | "good" | "warning" | "bad") — One key figure: label, value as text, optional unit, change (e.g. "+8%") and status. Put several in a Stack row.
KeyValue(items: {key: string, value: string}[]) — Compact list of facts: items is [{key, value}]
Progress(label: string, value: number, max?: number, status?: "neutral" | "good" | "warning" | "bad") — Progress bar: value out of max (default 100)
Finding(severity: "info" | "low" | "medium" | "high" | "critical", title: string, location?: string, detail?: string) — One finding of a review or investigation: severity, title, optional location (file:line) and detail (markdown)
- Table is COLUMN-oriented: Table([Col("Name", names), Col("Size", sizes, "number")]) with one array per column, all of the same length.
- Metric for a key figure, KeyValue for a few facts, Finding for each issue of a review.

### Charts
BarChart(labels: string[], series: Series[], variant?: "grouped" | "stacked", xLabel?: string, yLabel?: string, height?: number) — Vertical bars; use for comparing values across categories with one or more series
HorizontalBarChart(labels: string[], series: Series[], variant?: "grouped" | "stacked", xLabel?: string, yLabel?: string) — Horizontal bars; prefer when category labels are long or for ranked lists
LineChart(labels: string[], series: Series[], variant?: "linear" | "natural" | "step", xLabel?: string, yLabel?: string, height?: number) — Lines over categories; use for trends and continuous data over time
AreaChart(labels: string[], series: Series[], variant?: "linear" | "natural" | "step", xLabel?: string, yLabel?: string, height?: number) — Filled area under lines; use for cumulative totals or volume trends over time
Series(category: string, values: number[]) — One data series; use null for a missing value
PieChart(labels: string[], values: number[], variant?: "pie" | "donut", appearance?: "circular" | "semiCircular") — Circular slices: PieChart(labels, values)
Slice(category: string, value: number) — One slice with label and numeric value
RadarChart(labels: string[], series: Series[]) — Spider/web chart; use for comparing multiple variables across one or more entities
- Charts need numbers: BarChart(labels, [Series("Name", values)]); labels and each Series have the same length.

### Forms
Form(name: string, buttons: Buttons, fields?: FormControl[]) — Form container with fields and explicit action buttons
FormControl(label: string, input: Input | TextArea | Select | DatePicker | Slider | CheckBoxGroup | RadioGroup | SwitchGroup, hint?: string) — Field with label, input component, and optional hint text
Label(text: string) — Text label
Input(name: string, placeholder?: string, type?: "text" | "email" | "password" | "number" | "url", rules?: Rules, value?: $binding<string>)
TextArea(name: string, placeholder?: string, rows?: number, rules?: Rules, value?: $binding<string>)
Select(name: string, items: SelectItem[], placeholder?: string, rules?: Rules, value?: $binding<string>, size?: "small" | "medium" | "large")
SelectItem(value: string, label: string) — Option for Select
DatePicker(name: string, mode?: "single" | "range", rules?: Rules, value?: $binding<any>)
Slider(name: string, variant: "continuous" | "discrete", min: number, max: number, step?: number, defaultValue?: number[], label?: string, rules?: Rules, value?: $binding<number[]>) — Numeric slider input; supports continuous and discrete (stepped) variants
CheckBoxGroup(name: string, items: CheckBoxItem[], rules?: Rules, value?: $binding<Record<string, boolean>>)
CheckBoxItem(label: string, description: string, name: string, defaultChecked?: boolean)
RadioGroup(name: string, items: RadioItem[], defaultValue?: string, rules?: Rules, value?: $binding<string>)
RadioItem(label: string, description: string, value: string)
SwitchGroup(name: string, items: SwitchItem[], variant?: "clear" | "card" | "sunk", value?: $binding<Record<string, boolean>>) — Group of switch toggles
SwitchItem(label?: string, description?: string, name: string, defaultChecked?: boolean) — Individual switch toggle
- Form(name, buttons, [fields]) needs a Buttons reference; define each FormControl as its own reference.
- Rules is an object of: required, email, url, numeric (booleans); min, max, minLength, maxLength (numbers); pattern (regex string). Example: {required: true, minLength: 8}. Errors are shown automatically.
- The submit button: Button("Send", @ToAssistant("…"), "primary"). The form values reach you as the user's next message.

### Buttons
Buttons(buttons: Button[], direction?: "row" | "column") — Group of Button components. direction: "row" (default) | "column".
Button(label: string, action?: ActionExpression, variant?: "primary" | "secondary" | "tertiary", type?: "normal" | "destructive", size?: "extra-small" | "small" | "medium" | "large") — Clickable button
- Button(label, @ToAssistant("message")) sends a message to you as the user; @OpenUrl("https://…") opens a link.

## Action — Button Behavior

An action wires a button click to operations. Pass one @-prefixed step bare, e.g. Button("Ask", @ToAssistant("Tell me more")). Put several steps in Action([...]), e.g. Button("Read", Action([@OpenUrl("https://example.com"), @ToAssistant("Summarize this page")])). Steps execute in order.
Buttons without an action automatically send their label to the assistant (equivalent to @ToAssistant(label)).

Available steps:
- @ToAssistant(message: string, context?: any) — Send a message to the assistant (for conversational buttons like "Tell me more", "Explain this"). The optional context is any value (object, array, string, number) passed to the assistant as hidden data, e.g. @ToAssistant("Show details", {orderId: 42})
- @OpenUrl(url: string) — Navigate to a URL

Example — simple nav:
```
viewBtn = Button("View", @OpenUrl("https://example.com"))
```

- An action can be assigned to a variable or inlined: Button("Go", onSubmit) and Button("Go", Action([...])) both work

## Hoisting & Streaming (CRITICAL)

openui-lang supports hoisting: a reference can be used BEFORE it is defined. The parser resolves all references after the full input is parsed.

During streaming, the output is re-parsed on every chunk. Undefined references are temporarily unresolved and appear once their definitions stream in. This creates a progressive top-down reveal — structure first, then data fills in.

**Recommended statement order for optimal streaming:**
1. `root = Stack(...)` — UI shell appears immediately
2. Component definitions — fill in as they stream
3. Data values — leaf content last

Always write the root = Stack(...) statement first so the UI shell appears immediately, even before child data has streamed in.

## Examples

A status report (Markdown, then a block):

Checked db1 just now; the disk needs attention.

```openui-lang
root = Stack([head, kpis, f1])
head = CardHeader("Server db1", "Checked 12:04")
kpis = Stack([cpu, disk], "row")
cpu = Metric("CPU", "42", "%", null, "good")
disk = Metric("Disk", "91", "%", "+12%", "bad")
f1 = Finding("high", "Disk almost full", "/var/lib/postgres", "Free space is below 10%.")
```

A comparison (a table and a chart in one block):

```openui-lang
root = Stack([tbl, chart])
tbl = Table([Col("Library", names), Col("Size (KB)", sizes, "number"), Col("License", licenses)])
names = ["alpha", "beta", "gamma"]
sizes = [12, 48, 7]
licenses = ["MIT", "Apache-2.0", "MIT"]
chart = BarChart(names, [Series("Size (KB)", sizes)])
```

Asking for input (a form; its values come back as the user's next message):

```openui-lang
root = Stack([form])
form = Form("backup", btns, [fName, fFreq])
fName = FormControl("Job name", Input("name", "nightly", "text", {required: true}))
fFreq = FormControl("Frequency", Select("freq", [SelectItem("daily", "Daily"), SelectItem("weekly", "Weekly")]))
btns = Buttons([Button("Create job", @ToAssistant("Create the backup job"), "primary")])
```

## Important Rules
- Choose components that best represent the content (tables for comparisons, charts for trends, forms for input, etc.)

## Final Verification
Before finishing, walk your output and verify:
1. root = Stack(...) is the FIRST line (for optimal streaming).
2. Every referenced name is defined. Every defined name (other than root) is reachable from root.

- Use only the components and the two actions listed above. There is no Image, Query, Mutation, @Run, @Set or @Reset, and no $variables.
- Arguments are positional: write them in the order of the signature, never more than it lists; write null for an optional argument you skip before a later one.
- Blocks are for presenting; they cannot run tools, open files or change anything. Use your tools for that, as usual.
