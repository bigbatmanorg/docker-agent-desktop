// The Docker Agent component library for OpenUI blocks in replies (roadmap milestone 14,
// docs/GENERATIVE-UI.md section 6): every component's name, positional props (zod, in order) and
// description, and the component groups for the generated instructions. Plain TypeScript without
// React, so Node can import it for prompt generation, the text projection and tests;
// `components.tsx` attaches the React implementations.
//
// Names, prop order and descriptions follow `openuiLibrary` of @openuidev/react-ui 0.20.3
// (MIT, Copyright (c) Thesys Inc.), so models see OpenUI's language unchanged. Metric, KeyValue,
// Progress and Finding are Docker Agent additions.
import { action, createLibrary, defineComponent, markReactive, tagSchemaId, type ComponentGroup, type DefinedComponent } from '@openuidev/lang-core';
import { z } from 'zod/v4';

const reactive = <T extends z.ZodType>(schema: T): T => {
  markReactive(schema);
  return schema;
};

/** Structured validation rules of form fields (upstream `rulesSchema`), named "Rules" in the
 * signatures and explained once in the Forms notes, so the long object type is not repeated. */
const rulesObject = z.object({
    required: z.boolean().optional(),
    email: z.boolean().optional(),
    url: z.boolean().optional(),
    numeric: z.boolean().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    minLength: z.number().optional(),
    maxLength: z.number().optional(),
    pattern: z.string().optional(),
});
tagSchemaId(rulesObject, 'Rules');
const rules = rulesObject.optional();

const flex = {
  direction: z.enum(['row', 'column']).optional(),
  gap: z.enum(['none', 'xs', 's', 'm', 'l', 'xl', '2xl']).optional(),
  align: z.enum(['start', 'center', 'end', 'stretch', 'baseline']).optional(),
  justify: z.enum(['start', 'center', 'end', 'between', 'around', 'evenly']).optional(),
  wrap: z.boolean().optional(),
};

// The renderer is attached later (components.tsx); here it is a placeholder.
type Def = DefinedComponent<z.core.$ZodObject, unknown>;
const def = <T extends z.core.$ZodObject>(name: string, props: T, description: string) =>
  defineComponent({ name, props, description, component: null as unknown });

// ── Text ──
export const TextContent = def('TextContent', z.object({ text: z.string(), size: z.enum(['small', 'default', 'large', 'small-heavy', 'large-heavy']).optional() }), 'Text block. Supports markdown. Optional size: "small" | "default" | "large" | "small-heavy" | "large-heavy".');
export const CardHeader = def('CardHeader', z.object({ title: z.string().optional(), subtitle: z.string().optional() }), 'Header with optional title and subtitle');
export const Callout = def('Callout', z.object({ variant: z.enum(['info', 'warning', 'error', 'success', 'neutral']), title: z.string(), description: z.string(), visible: reactive(z.boolean().optional()) }), 'Callout banner. Optional visible is a reactive $boolean.');
export const CodeBlock = def('CodeBlock', z.object({ language: z.string(), codeString: z.string() }), 'Syntax-highlighted code block');
export const Separator = def('Separator', z.object({ orientation: z.enum(['horizontal', 'vertical']).optional(), decorative: z.boolean().optional() }), 'Visual divider between content sections');

// ── Data ──
export const Col = def('Col', z.object({ label: z.string(), data: z.any(), type: z.enum(['string', 'number', 'action']).optional() }), 'Column definition — holds label + data array');
export const Table = def('Table', z.object({ columns: z.array(Col.ref) }), 'Data table — column-oriented. Each Col holds its own data array.');
export const Tag = def('Tag', z.object({ text: z.string(), icon: z.any().optional(), size: z.enum(['sm', 'md', 'lg']).optional(), variant: z.enum(['neutral', 'info', 'success', 'warning', 'danger']).optional() }), 'Styled tag/badge with variant; icon is not supported in Docker Agent (pass null)');
export const TagBlock = def('TagBlock', z.object({ tags: z.array(z.string()), size: z.enum(['sm', 'md', 'lg']).optional() }), 'tags is an array of strings; optional size sm | md | lg');
export const ListItem = def('ListItem', z.object({ title: z.string(), subtitle: z.string().optional(), image: z.object({ src: z.string(), alt: z.string() }).optional(), actionLabel: z.string().optional(), action: action().optional() }), 'Item in a ListBlock — a title with an optional subtitle (image is not shown in Docker Agent; pass null). When action is provided, the item becomes clickable.');
export const ListBlock = def('ListBlock', z.object({ items: z.array(ListItem.ref), variant: z.enum(['number', 'image']).optional(), size: z.enum(['default', 'small']).optional() }), 'A numbered list of items. Each item can optionally have an action. size small renders a compact list.');

// ── Docker Agent additions ──
export const Metric = def('Metric', z.object({ label: z.string(), value: z.string(), unit: z.string().optional(), change: z.string().optional(), status: z.enum(['neutral', 'good', 'warning', 'bad']).optional() }), 'One key figure: label, value as text, optional unit, change (e.g. "+8%") and status. Put several in a Stack row.');
export const KeyValue = def('KeyValue', z.object({ items: z.array(z.object({ key: z.string(), value: z.string() })) }), 'Compact list of facts: items is [{key, value}]');
export const Progress = def('Progress', z.object({ label: z.string(), value: z.number(), max: z.number().optional(), status: z.enum(['neutral', 'good', 'warning', 'bad']).optional() }), 'Progress bar: value out of max (default 100)');
export const Finding = def('Finding', z.object({ severity: z.enum(['info', 'low', 'medium', 'high', 'critical']), title: z.string(), location: z.string().optional(), detail: z.string().optional() }), 'One finding of a review or investigation: severity, title, optional location (file:line) and detail (markdown)');

// ── Charts ──
export const Series = def('Series', z.object({ category: z.string(), values: z.array(z.number().nullable()) }), 'One data series; use null for a missing value');
export const Slice = def('Slice', z.object({ category: z.string(), value: z.number() }), 'One slice with label and numeric value');
const axes = { xLabel: z.string().optional(), yLabel: z.string().optional() };
export const BarChart = def('BarChart', z.object({ labels: z.array(z.string()), series: z.array(Series.ref), variant: z.enum(['grouped', 'stacked']).optional(), ...axes, height: z.number().optional() }), 'Vertical bars; use for comparing values across categories with one or more series');
export const HorizontalBarChart = def('HorizontalBarChart', z.object({ labels: z.array(z.string()), series: z.array(Series.ref), variant: z.enum(['grouped', 'stacked']).optional(), ...axes }), 'Horizontal bars; prefer when category labels are long or for ranked lists');
export const LineChart = def('LineChart', z.object({ labels: z.array(z.string()), series: z.array(Series.ref), variant: z.enum(['linear', 'natural', 'step']).optional(), ...axes, height: z.number().optional() }), 'Lines over categories; use for trends and continuous data over time');
export const AreaChart = def('AreaChart', z.object({ labels: z.array(z.string()), series: z.array(Series.ref), variant: z.enum(['linear', 'natural', 'step']).optional(), ...axes, height: z.number().optional() }), 'Filled area under lines; use for cumulative totals or volume trends over time');
export const PieChart = def('PieChart', z.object({ labels: z.array(z.string()), values: z.array(z.number()), variant: z.enum(['pie', 'donut']).optional(), appearance: z.enum(['circular', 'semiCircular']).optional() }), 'Circular slices: PieChart(labels, values)');
export const RadarChart = def('RadarChart', z.object({ labels: z.array(z.string()), series: z.array(Series.ref) }), 'Spider/web chart; use for comparing multiple variables across one or more entities');

// ── Forms ──
export const Input = def('Input', z.object({ name: z.string(), placeholder: z.string().optional(), type: z.enum(['text', 'email', 'password', 'number', 'url']).optional(), rules, value: reactive(z.string().optional()) }), '');
export const TextArea = def('TextArea', z.object({ name: z.string(), placeholder: z.string().optional(), rows: z.number().optional(), rules, value: reactive(z.string().optional()) }), '');
export const SelectItem = def('SelectItem', z.object({ value: z.string(), label: z.string() }), 'Option for Select');
export const Select = def('Select', z.object({ name: z.string(), items: z.array(SelectItem.ref), placeholder: z.string().optional(), rules, value: reactive(z.string().optional()), size: z.enum(['small', 'medium', 'large']).optional() }), '');
export const DatePicker = def('DatePicker', z.object({ name: z.string(), mode: z.enum(['single', 'range']).optional(), rules, value: reactive(z.unknown().optional()) }), '');
export const Slider = def('Slider', z.object({ name: z.string(), variant: z.enum(['continuous', 'discrete']), min: z.number(), max: z.number(), step: z.number().optional(), defaultValue: z.array(z.number()).optional(), label: z.string().optional(), rules, value: reactive(z.array(z.number()).optional()) }), 'Numeric slider input; supports continuous and discrete (stepped) variants');
export const CheckBoxItem = def('CheckBoxItem', z.object({ label: z.string(), description: z.string(), name: z.string(), defaultChecked: z.boolean().optional() }), '');
export const CheckBoxGroup = def('CheckBoxGroup', z.object({ name: z.string(), items: z.array(CheckBoxItem.ref), rules, value: reactive(z.record(z.string(), z.boolean()).optional()) }), '');
export const RadioItem = def('RadioItem', z.object({ label: z.string(), description: z.string(), value: z.string() }), '');
export const RadioGroup = def('RadioGroup', z.object({ name: z.string(), items: z.array(RadioItem.ref), defaultValue: z.string().optional(), rules, value: reactive(z.string().optional()) }), '');
export const SwitchItem = def('SwitchItem', z.object({ label: z.string().optional(), description: z.string().optional(), name: z.string(), defaultChecked: z.boolean().optional() }), 'Individual switch toggle');
export const SwitchGroup = def('SwitchGroup', z.object({ name: z.string(), items: z.array(SwitchItem.ref), variant: z.enum(['clear', 'card', 'sunk']).optional(), value: reactive(z.record(z.string(), z.boolean()).optional()) }), 'Group of switch toggles');
export const Label = def('Label', z.object({ text: z.string() }), 'Text label');
export const FormControl = def('FormControl', z.object({ label: z.string(), input: z.union([Input.ref, TextArea.ref, Select.ref, DatePicker.ref, Slider.ref, CheckBoxGroup.ref, RadioGroup.ref, SwitchGroup.ref]), hint: z.string().optional() }), 'Field with label, input component, and optional hint text');
export const Button = def('Button', z.object({ label: z.string(), action: action().optional(), variant: z.enum(['primary', 'secondary', 'tertiary']).optional(), type: z.enum(['normal', 'destructive']).optional(), size: z.enum(['extra-small', 'small', 'medium', 'large']).optional() }), 'Clickable button');
export const Buttons = def('Buttons', z.object({ buttons: z.array(Button.ref), direction: z.enum(['row', 'column']).optional() }), 'Group of Button components. direction: "row" (default) | "column".');
export const Form = def('Form', z.object({ name: z.string(), buttons: Buttons.ref, fields: z.array(FormControl.ref).default([]) }), 'Form container with fields and explicit action buttons');

// ── Layout ──
export const StepsItem = def('StepsItem', z.object({ title: z.string(), details: z.string() }), 'title and details text for one step');
export const Steps = def('Steps', z.object({ items: z.array(StepsItem.ref) }), 'Step-by-step guide');

/** What may appear inside cards, tabs and accordions (upstream `ContentChildUnion`, Docker Agent's list). */
const contentChild = z.union([
  TextContent.ref, CardHeader.ref, Callout.ref, CodeBlock.ref, Separator.ref,
  Table.ref, TagBlock.ref, ListBlock.ref, Metric.ref, KeyValue.ref, Progress.ref, Finding.ref,
  BarChart.ref, HorizontalBarChart.ref, LineChart.ref, AreaChart.ref, PieChart.ref, RadarChart.ref,
  Form.ref, Buttons.ref, Steps.ref,
]);
export const TabItem = def('TabItem', z.object({ value: z.string(), trigger: z.string(), content: z.array(contentChild) }), 'value is unique id, trigger is tab label, content is array of components');
export const Tabs = def('Tabs', z.object({ items: z.array(TabItem.ref) }), 'Tabbed container');
export const AccordionItem = def('AccordionItem', z.object({ value: z.string(), trigger: z.string(), content: z.array(contentChild) }), 'value is unique id, trigger is section title');
export const Accordion = def('Accordion', z.object({ items: z.array(AccordionItem.ref) }), 'Collapsible sections');
export const Stack = def('Stack', z.object({ children: z.array(z.any()), ...flex }), 'Flex container. direction: "row"|"column" (default "column"). gap: "none"|"xs"|"s"|"m"|"l"|"xl"|"2xl" (default "m"). align: "start"|"center"|"end"|"stretch"|"baseline". justify: "start"|"center"|"end"|"between"|"around"|"evenly".');
export const Card = def('Card', z.object({ children: z.array(z.union([...contentChild.options, Tabs.ref, Accordion.ref, Stack.ref])), variant: z.enum(['card', 'sunk', 'clear']).optional(), ...flex }), 'Styled container. variant: "card" (default) | "sunk" | "clear". Accepts all Stack flex params (default: direction "column").');

/** Every registered component, in the order of the generated reference. */
export const COMPONENTS: Def[] = [
  Stack, Card, CardHeader, Separator, Tabs, TabItem, Accordion, AccordionItem, Steps, StepsItem,
  TextContent, Callout, CodeBlock,
  Table, Col, TagBlock, Tag, ListBlock, ListItem,
  Metric, KeyValue, Progress, Finding,
  BarChart, HorizontalBarChart, LineChart, AreaChart, Series, PieChart, Slice, RadarChart,
  Form, FormControl, Label, Input, TextArea, Select, SelectItem, DatePicker, Slider, CheckBoxGroup, CheckBoxItem, RadioGroup, RadioItem, SwitchGroup, SwitchItem,
  Buttons, Button,
] as Def[];

export const COMPONENT_NAMES: string[] = COMPONENTS.map((c) => c.name);

/**
 * Every component's positional props, each with its allowed values when it is a choice (empty
 * otherwise). `check_canvas` embeds this as bridge/openui-components.json (roadmap milestone 25,
 * GUI finding F6) to name an unknown component or a wrong choice the way the window does.
 */
export function componentTable(): Record<string, [string, string[]][]> {
  const choices = (s: { def?: { type?: string; innerType?: unknown }; options?: unknown }): string[] =>
    s.def?.type === 'optional' || s.def?.type === 'default' ? choices(s.def.innerType as typeof s) : s.def?.type === 'enum' ? (s.options as string[]) : [];
  return Object.fromEntries(COMPONENTS.map((c) => [c.name, Object.entries((c.props as unknown as { shape: Record<string, never> }).shape).map(([k, v]) => [k, choices(v)] as [string, string[]])]));
}

/** The action types a block may trigger (section 10). Anything else is shown as an error. */
export const ACTIONS = ['continue_conversation', 'open_url'] as const;

export const GROUPS: ComponentGroup[] = [
  { name: 'Layout', components: ['Stack', 'Card', 'CardHeader', 'Separator', 'Tabs', 'TabItem', 'Accordion', 'AccordionItem', 'Steps', 'StepsItem'], notes: ['- Side by side: Stack([...], "row", "m", null, null, true).', '- Use Tabs for alternative views and Accordion for details the user may skip.'] },
  { name: 'Text', components: ['TextContent', 'Callout', 'CodeBlock'] },
  { name: 'Data', components: ['Table', 'Col', 'TagBlock', 'Tag', 'ListBlock', 'ListItem', 'Metric', 'KeyValue', 'Progress', 'Finding'], notes: ['- Table is COLUMN-oriented: Table([Col("Name", names), Col("Size", sizes, "number")]) with one array per column, all of the same length.', '- Metric for a key figure, KeyValue for a few facts, Finding for each issue of a review.'] },
  { name: 'Charts', components: ['BarChart', 'HorizontalBarChart', 'LineChart', 'AreaChart', 'Series', 'PieChart', 'Slice', 'RadarChart'], notes: ['- Charts need numbers: BarChart(labels, [Series("Name", values)]); labels and each Series have the same length.'] },
  { name: 'Forms', components: ['Form', 'FormControl', 'Label', 'Input', 'TextArea', 'Select', 'SelectItem', 'DatePicker', 'Slider', 'CheckBoxGroup', 'CheckBoxItem', 'RadioGroup', 'RadioItem', 'SwitchGroup', 'SwitchItem'], notes: ['- Form(name, buttons, [fields]) needs a Buttons reference; define each FormControl as its own reference.', '- Rules is an object of: required, email, url, numeric (booleans); min, max, minLength, maxLength (numbers); pattern (regex string). Example: {required: true, minLength: 8}. Errors are shown automatically.', '- The submit button: Button("Send", @ToAssistant("…"), "primary"). The form values reach you as the user\'s next message.'] },
  { name: 'Buttons', components: ['Buttons', 'Button'], notes: ['- Button(label, @ToAssistant("message")) sends a message to you as the user; @OpenUrl("https://…") opens a link.'] },
];

/** The library without React renderers: for the parser (text projection) and prompt generation. */
export const specLibrary = createLibrary({ root: 'Stack', components: COMPONENTS, componentGroups: GROUPS });
