// React implementations of the Docker Agent OpenUI library (roadmap milestone 14, docs/GENERATIVE-UI.md
// section 6, option B): every component of `registry.ts`, styled with Docker Agent's tokens and kit,
// light and dark through the CSS variables. Markdown goes through Docker Agent's sanitized `Markdown`,
// links through `openLink`; no images, no HTML, no network. Component structure and behaviour
// follow @openuidev/react-ui 0.20.3's genui-lib (MIT, Copyright (c) Thesys Inc.).
import {
  createLibrary,
  FormNameContext,
  FormValidationContext,
  parseStructuredRules,
  useCreateFormValidation,
  useFormName,
  useFormValidation,
  useIsStreaming,
  useSetDefaultValue,
  useStateField,
  useTriggerAction,
  type ComponentRenderProps,
  type ComponentRenderer,
} from '@openuidev/react-lang';
import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Info, OctagonAlert } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Badge } from '../ui/kit/badge.tsx';
import { Button as KitButton } from '../ui/kit/button.tsx';
import { Input as KitInput, Textarea } from '../ui/kit/input.tsx';
import { Select as KitSelect, Tabs as KitTabs, TabsContent, TabsList, TabsTrigger } from '../ui/kit/misc.tsx';
import { openLink } from '../ui/links.tsx';
import { CodeBlock as MarkdownCode, Markdown } from '../ui/Markdown.tsx';
import { cn } from '../ui/utils.ts';
import * as C from './charts.tsx';
import * as R from './registry.ts';

/** Per block: why actions are off (null: on) and whether the block already sent its message. */
export interface BlockActions {
  disabledReason: string | null;
  sent: boolean;
}
export const BlockActionsContext = createContext<BlockActions>({ disabledReason: null, sent: false });

/** Tables show at most this many rows; the rest is in the source. */
export const MAX_TABLE_ROWS = 500;

type P = ComponentRenderProps<Record<string, unknown>>;
const s = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const propsOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && 'props' in v ? ((v as { props: Record<string, unknown> }).props ?? {}) : {});

// ── Layout ──

const GAP: Record<string, string> = { none: 'gap-0', xs: 'gap-1', s: 'gap-2', m: 'gap-3', l: 'gap-4', xl: 'gap-6', '2xl': 'gap-8' };
const ALIGN: Record<string, string> = { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch', baseline: 'items-baseline' };
const JUSTIFY: Record<string, string> = { start: 'justify-start', center: 'justify-center', end: 'justify-end', between: 'justify-between', around: 'justify-around', evenly: 'justify-evenly' };
function flexClass(p: Record<string, unknown>): string {
  const row = p.direction === 'row';
  return cn('flex min-w-0', row ? 'flex-row [&>*]:min-w-0 [&>*]:flex-1' : 'flex-col', GAP[s(p.gap)] ?? 'gap-3', ALIGN[s(p.align)], JUSTIFY[s(p.justify)], p.wrap === true && 'flex-wrap [&>*]:basis-56');
}

const Stack = ({ props, renderNode }: P) => <div className={flexClass(props)}>{renderNode(props.children) as ReactNode}</div>;

const Card = ({ props, renderNode }: P) => (
  <section className={cn('rounded-lg p-3', props.variant === 'sunk' ? 'bg-muted' : props.variant === 'clear' ? '' : 'border bg-card shadow-sm', flexClass(props))}>{renderNode(props.children) as ReactNode}</section>
);

const CardHeader = ({ props }: P) => (
  <header className="min-w-0">
    {props.title ? <h3 className="text-sm font-semibold">{s(props.title)}</h3> : null}
    {props.subtitle ? <p className="text-xs text-muted-foreground">{s(props.subtitle)}</p> : null}
  </header>
);

const Separator = ({ props }: P) =>
  props.orientation === 'vertical' ? <div role="separator" aria-orientation="vertical" className="w-px self-stretch bg-border" /> : <hr className="border-border" />;

const Tabs = ({ props, renderNode }: P) => {
  const items = arr(props.items).map(propsOf).filter((p) => s(p.value));
  const [tab, setTab] = useState(() => s(items[0]?.value));
  if (!items.length) return null;
  const current = items.some((i) => s(i.value) === tab) ? tab : s(items[0]!.value);
  return (
    <KitTabs value={current} onValueChange={setTab} className="min-w-0">
      <TabsList>
        {items.map((i) => (
          <TabsTrigger key={s(i.value)} value={s(i.value)}>{s(i.trigger)}</TabsTrigger>
        ))}
      </TabsList>
      {items.map((i) => (
        <TabsContent key={s(i.value)} value={s(i.value)} className="mt-2 flex flex-col gap-3">{renderNode(i.content) as ReactNode}</TabsContent>
      ))}
    </KitTabs>
  );
};
const TabItem = ({ props, renderNode }: P) => <div className="flex flex-col gap-3">{renderNode(props.content) as ReactNode}</div>;

function AccordionSection({ trigger, children }: { trigger: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b last:border-b-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 py-2 text-left text-[13px] font-medium hover:underline">
        {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
        {trigger}
      </button>
      {open ? <div className="flex flex-col gap-3 pb-3 pl-5">{children}</div> : null}
    </div>
  );
}
const Accordion = ({ props, renderNode }: P) => (
  <div className="rounded-lg border px-3">
    {arr(props.items).map((it, i) => {
      const p = propsOf(it);
      return <AccordionSection key={s(p.value) || i} trigger={s(p.trigger)}>{renderNode(p.content) as ReactNode}</AccordionSection>;
    })}
  </div>
);
const AccordionItem = ({ props, renderNode }: P) => <AccordionSection trigger={s(props.trigger)}>{renderNode(props.content) as ReactNode}</AccordionSection>;

const Steps = ({ props }: P) => (
  <ol className="flex flex-col gap-2">
    {arr(props.items).map((it, i) => {
      const p = propsOf(it);
      return (
        <li key={i} className="flex gap-2.5">
          <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">{i + 1}</span>
          <div className="min-w-0">
            <div className="text-[13px] font-medium">{s(p.title)}</div>
            {p.details ? <div className="text-xs text-muted-foreground"><Markdown text={s(p.details)} onLink={(h) => void openLink(h)} /></div> : null}
          </div>
        </li>
      );
    })}
  </ol>
);
const StepsItem = ({ props }: P) => (
  <div>
    <div className="text-[13px] font-medium">{s(props.title)}</div>
    <div className="text-xs text-muted-foreground">{s(props.details)}</div>
  </div>
);

// ── Text ──

const SIZE: Record<string, string> = { small: 'text-xs', default: '', large: 'text-base', 'small-heavy': 'text-xs font-semibold', 'large-heavy': 'text-lg font-semibold' };
const TextContent = ({ props }: P) => (
  <div className={cn('min-w-0', SIZE[s(props.size)])}>
    <Markdown text={s(props.text)} onLink={(h) => void openLink(h)} />
  </div>
);

const CALLOUT: Record<string, { cls: string; Icon: typeof Info }> = {
  info: { cls: 'border-primary/40 bg-primary/5', Icon: Info },
  warning: { cls: 'border-warning/50 bg-warning/10', Icon: AlertTriangle },
  error: { cls: 'border-destructive/50 bg-destructive/10', Icon: OctagonAlert },
  success: { cls: 'border-success/50 bg-success/10', Icon: CircleCheck },
  neutral: { cls: 'bg-muted', Icon: Info },
};
const Callout = ({ props }: P) => {
  const field = useStateField('visible', props.visible);
  if (field.value === false) return null;
  const v = CALLOUT[s(props.variant)] ?? CALLOUT.neutral!;
  return (
    <div role="note" className={cn('flex gap-2 rounded-lg border p-2.5', v.cls)}>
      <v.Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">
        <div className="text-[13px] font-semibold">{s(props.title)}</div>
        {props.description ? <div className="text-[13px]"><Markdown text={s(props.description)} onLink={(h) => void openLink(h)} /></div> : null}
      </div>
    </div>
  );
};

const CodeBlock = ({ props }: P) => <MarkdownCode code={s(props.codeString)} lang={s(props.language) || undefined} />;

// ── Data ──

function Cell({ value, renderNode }: { value: unknown; renderNode: (v: unknown) => unknown }) {
  if (value == null) return null;
  if (typeof value === 'object') return <>{renderNode(value) as ReactNode}</>;
  return <>{String(value)}</>;
}
const Table = ({ props, renderNode }: P) => {
  const cols = arr(props.columns).map(propsOf);
  const data = cols.map((c) => arr(c.data));
  const rows = Math.max(0, ...data.map((d) => d.length));
  const shown = Math.min(rows, MAX_TABLE_ROWS);
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border">
      <table className="w-full border-collapse text-[13px]">
        <thead className="bg-muted/60">
          <tr>
            {cols.map((c, i) => (
              <th key={i} scope="col" className={cn('border-b px-2.5 py-1.5 text-left font-medium', c.type === 'number' && 'text-right')}>{s(c.label)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: shown }, (_, r) => (
            <tr key={r} className="border-b last:border-b-0">
              {data.map((d, c) => (
                <td key={c} className={cn('px-2.5 py-1.5 align-top', cols[c]!.type === 'number' && 'text-right tabular-nums')}>
                  <Cell value={d[r]} renderNode={renderNode} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows > shown ? <p className="border-t px-2.5 py-1 text-xs text-muted-foreground">{rows - shown} more rows (see the source)</p> : null}
    </div>
  );
};
const Col = () => null;

const TAG: Record<string, 'default' | 'primary' | 'success' | 'warning' | 'destructive' | 'outline'> = { neutral: 'default', info: 'primary', success: 'success', warning: 'warning', danger: 'destructive' };
const Tag = ({ props }: P) => <Badge variant={TAG[s(props.variant)] ?? 'default'} className={props.size === 'lg' ? 'text-[13px]' : undefined}>{s(props.text)}</Badge>;
const TagBlock = ({ props }: P) => (
  <div className="flex flex-wrap gap-1">
    {arr(props.tags).map((t, i) => (
      <Badge key={i}>{s(t)}</Badge>
    ))}
  </div>
);

function ActionButton({ label, action, className, children, variant = 'outline', destructive = false }: { label: string; action: unknown; className?: string; children?: ReactNode; variant?: 'default' | 'outline' | 'ghost'; destructive?: boolean }) {
  const trigger = useTriggerAction();
  const streaming = useIsStreaming();
  const formName = useFormName();
  const validation = useFormValidation();
  const block = useContext(BlockActionsContext);
  const off = streaming || block.sent || block.disabledReason !== null;
  const title = block.sent ? 'Sent' : block.disabledReason ?? (streaming ? 'The reply is still arriving' : undefined);
  return (
    <KitButton
      variant={destructive ? 'destructive' : variant}
      size="sm"
      className={className}
      disabled={off}
      title={title}
      onClick={() => {
        // Primary buttons of a form check its fields first and send nothing when one is invalid.
        if (validation && variant === 'default' && !validation.validateForm()) return;
        void trigger(label, formName, action as never);
      }}
    >
      {children ?? label}
      {block.sent ? <Check aria-hidden className="size-3.5" /> : null}
    </KitButton>
  );
}

const ListBlock = ({ props }: P) => (
  <ol className={cn('flex flex-col', props.size === 'small' ? 'gap-0.5' : 'gap-1.5')}>
    {arr(props.items).map((it, i) => {
      const p = propsOf(it);
      return (
        <li key={i} className="flex items-start gap-2">
          <span aria-hidden className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px]">{s(p.title)}</div>
            {p.subtitle ? <div className="text-xs text-muted-foreground">{s(p.subtitle)}</div> : null}
          </div>
          {p.action ? <ActionButton label={s(p.actionLabel) || s(p.title)} action={p.action} /> : null}
        </li>
      );
    })}
  </ol>
);
const ListItem = ({ props }: P) => (
  <div className="flex items-start gap-2">
    <div className="min-w-0 flex-1 text-[13px]">{s(props.title)}</div>
    {props.action ? <ActionButton label={s(props.actionLabel) || s(props.title)} action={props.action} /> : null}
  </div>
);

const STATUS: Record<string, string> = { good: 'text-success', warning: 'text-warning', bad: 'text-destructive', neutral: '' };
const Metric = ({ props }: P) => (
  <div className="min-w-0 rounded-lg border bg-card p-2.5">
    <div className="truncate text-xs text-muted-foreground">{s(props.label)}</div>
    <div className={cn('text-xl font-semibold tabular-nums', STATUS[s(props.status)])}>
      {s(props.value)}
      {props.unit ? <span className="ml-0.5 text-sm font-normal text-muted-foreground">{s(props.unit)}</span> : null}
    </div>
    {props.change ? <div className="text-xs text-muted-foreground">{s(props.change)}</div> : null}
  </div>
);

const KeyValue = ({ props }: P) => (
  <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
    {arr(props.items).map((it, i) => {
      const o = (it ?? {}) as Record<string, unknown>;
      return (
        <div key={i} className="contents">
          <dt className="text-muted-foreground">{s(o.key)}</dt>
          <dd className="min-w-0 break-words">{s(o.value)}</dd>
        </div>
      );
    })}
  </dl>
);

const BAR: Record<string, string> = { good: 'bg-success', warning: 'bg-warning', bad: 'bg-destructive', neutral: 'bg-primary' };
const Progress = ({ props }: P) => {
  const max = typeof props.max === 'number' && props.max > 0 ? props.max : 100;
  const value = typeof props.value === 'number' ? Math.min(max, Math.max(0, props.value)) : 0;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex justify-between text-xs">
        <span>{s(props.label)}</span>
        <span className="tabular-nums text-muted-foreground">{Math.round((value / max) * 100)}%</span>
      </div>
      <div role="progressbar" aria-label={s(props.label)} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full', BAR[s(props.status)] ?? 'bg-primary')} style={{ width: `${(value / max) * 100}%` }} />
      </div>
    </div>
  );
};

const SEVERITY: Record<string, { variant: 'default' | 'primary' | 'warning' | 'destructive'; Icon: typeof Info }> = {
  info: { variant: 'default', Icon: Info },
  low: { variant: 'primary', Icon: CircleAlert },
  medium: { variant: 'warning', Icon: AlertTriangle },
  high: { variant: 'destructive', Icon: OctagonAlert },
  critical: { variant: 'destructive', Icon: OctagonAlert },
};
const Finding = ({ props }: P) => {
  const v = SEVERITY[s(props.severity)] ?? SEVERITY.info!;
  return (
    <div className="flex gap-2 rounded-lg border p-2.5">
      <v.Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={v.variant}>{s(props.severity) || 'info'}</Badge>
          <span className="text-[13px] font-semibold">{s(props.title)}</span>
          {props.location ? <code className="text-xs text-muted-foreground">{s(props.location)}</code> : null}
        </div>
        {props.detail ? <div className="mt-1 text-[13px]"><Markdown text={s(props.detail)} onLink={(h) => void openLink(h)} /></div> : null}
      </div>
    </div>
  );
};

// ── Charts ──

const optNum = (v: unknown) => (typeof v === 'number' ? v : undefined);
const optStr = (v: unknown) => (typeof v === 'string' ? v : undefined);
const xy = (p: Record<string, unknown>) => ({ labels: C.toLabels(p.labels), series: C.toSeries(p.series), variant: optStr(p.variant), xLabel: optStr(p.xLabel), yLabel: optStr(p.yLabel), height: optNum(p.height) });
const NoData = () => <p className="text-xs text-muted-foreground">No data to chart.</p>;
const BarChart = ({ props }: P) => (C.toLabels(props.labels).length ? <C.BarChart {...xy(props)} /> : <NoData />);
const HorizontalBarChart = ({ props }: P) => (C.toLabels(props.labels).length ? <C.HorizontalBarChart {...xy(props)} /> : <NoData />);
const LineChart = ({ props }: P) => (C.toLabels(props.labels).length ? <C.LineChart {...xy(props)} /> : <NoData />);
const AreaChart = ({ props }: P) => (C.toLabels(props.labels).length ? <C.LineChart {...xy(props)} area /> : <NoData />);
const PieChart = ({ props }: P) => {
  const labels = C.toLabels(props.labels);
  return labels.length ? <C.PieChart labels={labels} values={arr(props.values).map((v) => (typeof v === 'number' ? v : null))} variant={optStr(props.variant)} appearance={optStr(props.appearance)} /> : <NoData />;
};
const RadarChart = ({ props }: P) => (C.toLabels(props.labels).length ? <C.RadarChart labels={C.toLabels(props.labels)} series={C.toSeries(props.series)} /> : <NoData />);
const Series = () => null;
const Slice = () => null;

// ── Forms ──

/** The id of the field a FormControl labels (set by FormControl for its input). */
const FieldIdContext = createContext<string | undefined>(undefined);

/** Registers a field's rules with the form and returns its error, if any. */
function useRules(name: string, rulesProp: unknown, getValue: () => unknown) {
  const validation = useFormValidation();
  const streaming = useIsStreaming();
  const rules = useMemo(() => parseStructuredRules(rulesProp), [rulesProp]);
  useEffect(() => {
    if (streaming || !validation || !rules.length) return undefined;
    validation.registerField(name, rules, getValue);
    return () => validation.unregisterField(name);
  }, [name, rules, validation, streaming, getValue]);
  return { validation, rules, error: validation?.getFieldError(name) };
}

const Form = ({ props, renderNode }: P) => {
  const validation = useCreateFormValidation();
  return (
    <FormValidationContext.Provider value={validation}>
      <FormNameContext.Provider value={s(props.name)}>
        <form role="form" aria-label={s(props.name)} className="flex flex-col gap-3" onSubmit={(e) => e.preventDefault()} noValidate>
          {renderNode(props.fields) as ReactNode}
          {renderNode(props.buttons) as ReactNode}
        </form>
      </FormNameContext.Provider>
    </FormValidationContext.Provider>
  );
};

const FormControl = ({ props, renderNode }: P) => {
  const id = useId();
  const name = s(propsOf(props.input).name);
  const validation = useFormValidation();
  const error = name ? validation?.getFieldError(name) : undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] font-medium">{s(props.label)}</label>
      <FieldIdContext.Provider value={id}>{renderNode(props.input) as ReactNode}</FieldIdContext.Provider>
      {props.hint ? <p className="text-xs text-muted-foreground">{s(props.hint)}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
};
const Label = ({ props }: P) => <span className="text-[13px] font-medium">{s(props.text)}</span>;

const Input = ({ props }: P) => {
  const id = useContext(FieldIdContext);
  const streaming = useIsStreaming();
  const field = useStateField(s(props.name), props.value);
  const getValue = useMemo(() => () => field.value, [field.value]);
  const { validation, rules, error } = useRules(field.name, props.rules, getValue);
  return (
    <KitInput
      id={id}
      name={field.name}
      type={s(props.type) || 'text'}
      placeholder={s(props.placeholder)}
      value={s(field.value)}
      disabled={streaming}
      aria-invalid={error ? true : undefined}
      onChange={(e) => {
        field.setValue(e.target.value);
        validation?.clearFieldError(field.name);
      }}
      onBlur={(e) => rules.length && validation?.validateField(field.name, e.target.value, rules)}
    />
  );
};

const TextArea = ({ props }: P) => {
  const id = useContext(FieldIdContext);
  const streaming = useIsStreaming();
  const field = useStateField(s(props.name), props.value);
  const getValue = useMemo(() => () => field.value, [field.value]);
  const { validation, rules, error } = useRules(field.name, props.rules, getValue);
  return (
    <Textarea
      id={id}
      name={field.name}
      rows={typeof props.rows === 'number' ? Math.min(20, Math.max(1, props.rows)) : 3}
      placeholder={s(props.placeholder)}
      value={s(field.value)}
      disabled={streaming}
      aria-invalid={error ? true : undefined}
      onChange={(e) => {
        field.setValue(e.target.value);
        validation?.clearFieldError(field.name);
      }}
      onBlur={(e) => rules.length && validation?.validateField(field.name, e.target.value, rules)}
    />
  );
};

const Select = ({ props }: P) => {
  const streaming = useIsStreaming();
  const field = useStateField(s(props.name), props.value);
  const getValue = useMemo(() => () => field.value, [field.value]);
  const { validation, rules } = useRules(field.name, props.rules, getValue);
  const options = arr(props.items).map(propsOf).map((p) => ({ value: s(p.value), label: s(p.label) || s(p.value) })).filter((o) => o.value);
  return (
    <KitSelect
      ariaLabel={s(props.placeholder) || field.name}
      value={typeof field.value === 'string' ? field.value : undefined}
      options={options}
      placeholder={s(props.placeholder) || 'Select…'}
      disabled={streaming}
      className="w-full"
      onValueChange={(v) => {
        field.setValue(v);
        if (rules.length) validation?.validateField(field.name, v, rules);
      }}
    />
  );
};
const SelectItem = () => null;

const DatePicker = ({ props }: P) => {
  const id = useContext(FieldIdContext);
  const streaming = useIsStreaming();
  const field = useStateField(s(props.name), props.value);
  const getValue = useMemo(() => () => field.value, [field.value]);
  const { validation } = useRules(field.name, props.rules, getValue);
  if (props.mode === 'range') {
    const v = (field.value && typeof field.value === 'object' ? field.value : {}) as { from?: string; to?: string };
    return (
      <div className="flex items-center gap-2">
        <KitInput id={id} type="date" aria-label="From" value={v.from ?? ''} disabled={streaming} onChange={(e) => field.setValue({ ...v, from: e.target.value })} />
        <span aria-hidden>–</span>
        <KitInput type="date" aria-label="To" value={v.to ?? ''} disabled={streaming} onChange={(e) => field.setValue({ ...v, to: e.target.value })} />
      </div>
    );
  }
  return (
    <KitInput
      id={id}
      type="date"
      value={typeof field.value === 'string' ? field.value : ''}
      disabled={streaming}
      onChange={(e) => {
        field.setValue(e.target.value);
        validation?.clearFieldError(field.name);
      }}
    />
  );
};

const Slider = ({ props }: P) => {
  const id = useContext(FieldIdContext);
  const streaming = useIsStreaming();
  const formName = useFormName();
  const field = useStateField(s(props.name), props.value);
  const min = typeof props.min === 'number' ? props.min : 0;
  const max = typeof props.max === 'number' && props.max > min ? props.max : min + 100;
  const step = typeof props.step === 'number' && props.step > 0 ? props.step : props.variant === 'discrete' ? 1 : (max - min) / 100;
  const defKey = JSON.stringify(arr(props.defaultValue).filter((x): x is number => typeof x === 'number'));
  const def = useMemo(() => JSON.parse(defKey) as number[], [defKey]);
  useSetDefaultValue({ formName, componentType: 'Slider', name: field.name, existingValue: field.value, defaultValue: def.length ? def : undefined });
  const current = Array.isArray(field.value) && typeof field.value[0] === 'number' ? field.value[0] : (def[0] ?? min);
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={current}
        disabled={streaming}
        aria-label={s(props.label) || field.name}
        className="w-full accent-[var(--primary)]"
        onChange={(e) => field.setValue([Number(e.target.value)])}
      />
      <output className="w-12 text-right text-xs tabular-nums">{current}</output>
    </div>
  );
};

/** A group of named checkboxes or switches: the value is {name: checked}. */
function useBooleanGroup(props: Record<string, unknown>, componentType: string) {
  const formName = useFormName();
  const field = useStateField(s(props.name), props.value);
  const items = arr(props.items).map(propsOf);
  // Keyed by content: `items` is a new array on every render.
  const key = JSON.stringify(items.map((i) => [s(i.name), i.defaultChecked === true]));
  const defaults = useMemo(() => Object.fromEntries(JSON.parse(key) as [string, boolean][]) as Record<string, boolean>, [key]);
  useSetDefaultValue({ formName, componentType, name: field.name, existingValue: field.value, defaultValue: items.length ? defaults : undefined });
  const value = (field.value && typeof field.value === 'object' ? field.value : defaults) as Record<string, boolean>;
  return { field, items, value };
}

const CheckBoxGroup = ({ props }: P) => {
  const streaming = useIsStreaming();
  const { field, items, value } = useBooleanGroup(props, 'CheckBoxGroup');
  const getValue = useMemo(() => () => (Object.values(value).some(Boolean) ? value : undefined), [value]);
  const { validation } = useRules(field.name, props.rules, getValue);
  return (
    <div role="group" className="flex flex-col gap-1.5">
      {items.map((i) => (
        <label key={s(i.name)} className="flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            className="mt-0.5 accent-[var(--primary)]"
            checked={value[s(i.name)] === true}
            disabled={streaming}
            onChange={(e) => {
              field.setValue({ ...value, [s(i.name)]: e.target.checked });
              validation?.clearFieldError(field.name);
            }}
          />
          <span>
            {s(i.label)}
            {i.description ? <span className="block text-xs text-muted-foreground">{s(i.description)}</span> : null}
          </span>
        </label>
      ))}
    </div>
  );
};
const CheckBoxItem = ({ props }: P) => <span className="text-[13px]">{s(props.label)}</span>;

const RadioGroup = ({ props }: P) => {
  const streaming = useIsStreaming();
  const formName = useFormName();
  const field = useStateField(s(props.name), props.value);
  useSetDefaultValue({ formName, componentType: 'RadioGroup', name: field.name, existingValue: field.value, defaultValue: typeof props.defaultValue === 'string' ? props.defaultValue : undefined });
  const getValue = useMemo(() => () => field.value, [field.value]);
  const { validation } = useRules(field.name, props.rules, getValue);
  const group = useId();
  const current = typeof field.value === 'string' ? field.value : s(props.defaultValue);
  return (
    <div role="radiogroup" className="flex flex-col gap-1.5">
      {arr(props.items).map(propsOf).map((i) => (
        <label key={s(i.value)} className="flex items-start gap-2 text-[13px]">
          <input
            type="radio"
            name={group}
            value={s(i.value)}
            className="mt-0.5 accent-[var(--primary)]"
            checked={current === s(i.value)}
            disabled={streaming}
            onChange={() => {
              field.setValue(s(i.value));
              validation?.clearFieldError(field.name);
            }}
          />
          <span>
            {s(i.label)}
            {i.description ? <span className="block text-xs text-muted-foreground">{s(i.description)}</span> : null}
          </span>
        </label>
      ))}
    </div>
  );
};
const RadioItem = ({ props }: P) => <span className="text-[13px]">{s(props.label)}</span>;

const SwitchGroup = ({ props }: P) => {
  const streaming = useIsStreaming();
  const { field, items, value } = useBooleanGroup(props, 'SwitchGroup');
  return (
    <div role="group" className={cn('flex flex-col gap-2', props.variant === 'card' && 'rounded-lg border p-2.5', props.variant === 'sunk' && 'rounded-lg bg-muted p-2.5')}>
      {items.map((i) => (
        // A native checkbox with the switch role: Radix's Switch inside a <form> re-renders forever
        // through its hidden form input once its default value is set (found in the jsdom tests).
        <label key={s(i.name)} className="flex items-center justify-between gap-3 text-[13px]">
          <span>
            {s(i.label) || s(i.name)}
            {i.description ? <span className="block text-xs text-muted-foreground">{s(i.description)}</span> : null}
          </span>
          <input
            type="checkbox"
            role="switch"
            className="peer h-4 w-7 shrink-0 cursor-default appearance-none rounded-full bg-input transition-colors before:block before:size-3 before:translate-x-0.5 before:translate-y-0.5 before:rounded-full before:bg-background before:transition-transform checked:bg-primary checked:before:translate-x-3.5 disabled:opacity-50 motion-reduce:transition-none motion-reduce:before:transition-none"
            checked={value[s(i.name)] === true}
            disabled={streaming}
            aria-label={s(i.label) || s(i.name)}
            onChange={(e) => field.setValue({ ...value, [s(i.name)]: e.target.checked })}
          />
        </label>
      ))}
    </div>
  );
};
const SwitchItem = ({ props }: P) => <span className="text-[13px]">{s(props.label) || s(props.name)}</span>;

// ── Buttons ──

const Buttons = ({ props, renderNode }: P) => <div className={cn('flex gap-2', props.direction === 'column' ? 'flex-col items-start' : 'flex-wrap')}>{renderNode(props.buttons) as ReactNode}</div>;

const Button = ({ props }: P) => {
  const variant = props.variant === 'secondary' ? 'outline' : props.variant === 'tertiary' ? 'ghost' : 'default';
  return <ActionButton label={s(props.label)} action={props.action} variant={variant} destructive={props.type === 'destructive'} />;
};

const RENDERERS: Record<string, ComponentRenderer<Record<string, unknown>>> = {
  Stack, Card, CardHeader, Separator, Tabs, TabItem, Accordion, AccordionItem, Steps, StepsItem,
  TextContent, Callout, CodeBlock,
  Table, Col, TagBlock, Tag, ListBlock, ListItem,
  Metric, KeyValue, Progress, Finding,
  BarChart, HorizontalBarChart, LineChart, AreaChart, Series, PieChart, Slice, RadarChart,
  Form, FormControl, Label, Input, TextArea, Select, SelectItem, DatePicker, Slider, CheckBoxGroup, CheckBoxItem, RadioGroup, RadioItem, SwitchGroup, SwitchItem,
  Buttons, Button,
};

/** The Docker Agent library with its React renderers, for `<Renderer>`. */
export const appLibrary = createLibrary({
  root: 'Stack',
  componentGroups: R.GROUPS,
  components: R.COMPONENTS.map((c) => {
    const component = RENDERERS[c.name];
    if (!component) throw new Error(`OpenUI component ${c.name} has no renderer`);
    return { ...c, component };
  }),
});
