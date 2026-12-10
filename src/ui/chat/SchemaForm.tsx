// Ported from apps/desktop/src/components/content/SchemaForm.tsx (old project, MIT).
// Generic JSON-Schema form (elicitations now; tool playground and Agent
// Studio later). Supports object/string/number/integer/boolean/enum/arrays
// (of scalars and of objects) and nested objects. Defaults are shown as hints
// and are NOT written into the value unless the user applies them. Unknown
// schema constructs fall back to a raw JSON field — never silently dropped.
import { Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { Button } from '../kit/button.tsx';
import { Input, Label, Textarea } from '../kit/input.tsx';
import { Switch } from '../kit/misc.tsx';

export interface Schema {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: unknown[];
  oneOf?: Schema[];
  anyOf?: Schema[];
  const?: unknown;
  items?: Schema;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  [k: string]: unknown;
}

const typeOf = (s: Schema): string => (Array.isArray(s.type) ? (s.type.find((t) => t !== 'null') ?? 'string') : (s.type ?? (s.properties ? 'object' : s.enum ? 'string' : 'unknown')));

/** Validate a value against the supported subset. Returns pointer → message. */
export function validateSchemaValue(schema: Schema, value: unknown, path = ''): Record<string, string> {
  const errs: Record<string, string> = {};
  const t = typeOf(schema);
  if (value === undefined || value === null || value === '') return errs;
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs[path] = 'Value is not one of the allowed options';
  if (t === 'object' && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const r of schema.required ?? []) if (obj[r] === undefined || obj[r] === '' || obj[r] === null) errs[`${path}/${r}`] = 'Required';
    for (const [k, sub] of Object.entries(schema.properties ?? {})) Object.assign(errs, validateSchemaValue(sub, obj[k], `${path}/${k}`));
  } else if ((t === 'number' || t === 'integer') && typeof value === 'number') {
    if (t === 'integer' && !Number.isInteger(value)) errs[path] = 'Must be a whole number';
    if (schema.minimum !== undefined && value < schema.minimum) errs[path] = `Must be ≥ ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) errs[path] = `Must be ≤ ${schema.maximum}`;
  } else if (t === 'string' && typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs[path] = `At least ${schema.minLength} characters`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs[path] = `At most ${schema.maxLength} characters`;
    if (schema.pattern) {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) errs[path] = `Must match ${schema.pattern}`;
      } catch {
        // invalid upstream pattern: not enforced
      }
    }
  } else if (t === 'array' && Array.isArray(value) && schema.items) {
    value.forEach((v, i) => Object.assign(errs, validateSchemaValue(schema.items!, v, `${path}/${i}`)));
  }
  return errs;
}

export function SchemaForm({ schema, value, onChange, errors, path = '' }: { schema: Schema; value: unknown; onChange: (v: unknown) => void; errors: Record<string, string>; path?: string }) {
  const t = typeOf(schema);
  if (t === 'object' && schema.properties) {
    const obj = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
    return (
      <div className="flex flex-col gap-3">
        {Object.entries(schema.properties).map(([k, sub]) => (
          <Field key={k} name={k} schema={sub} required={schema.required?.includes(k) ?? false} error={errors[`${path}/${k}`]} path={`${path}/${k}`} errors={errors} value={obj[k]} onChange={(v) => {
            const next = { ...obj };
            if (v === undefined) delete next[k];
            else next[k] = v;
            onChange(next);
          }} />
        ))}
      </div>
    );
  }
  return <Field name={schema.title ?? 'value'} schema={schema} required={false} error={errors[path]} path={path} errors={errors} value={value} onChange={onChange} />;
}

function Field({ name, schema, required, error, value, onChange, path, errors }: { name: string; schema: Schema; required: boolean; error: string | undefined; value: unknown; onChange: (v: unknown) => void; path: string; errors: Record<string, string> }) {
  const id = useId();
  const t = typeOf(schema);
  const label = (
    <Label htmlFor={id} className="flex items-baseline gap-1">
      <span className="text-foreground">{schema.title ?? name}</span>
      {required ? <span className="text-destructive" aria-label="required">*</span> : null}
      {schema.default !== undefined ? (
        <button type="button" className="ml-auto text-[11px] text-primary underline" onClick={() => onChange(schema.default)} title="Apply the schema default">
          default: {JSON.stringify(schema.default)}
        </button>
      ) : null}
    </Label>
  );
  const help = schema.description ? <div className="text-[11px] text-muted-foreground">{schema.description}</div> : null;
  const err = error ? <div role="alert" className="text-[11px] text-destructive">{error}</div> : null;
  let control: React.ReactNode;
  const options = schema.enum ?? (schema.oneOf ?? schema.anyOf)?.filter((o) => o.const !== undefined).map((o) => o.const);
  if (options && options.length) {
    control = (
      <select id={id} aria-invalid={!!error} className="h-8 rounded-md border border-input bg-background px-2 text-[13px]" value={value === undefined ? '' : JSON.stringify(value)} onChange={(e) => onChange(e.target.value === '' ? undefined : JSON.parse(e.target.value))}>
        <option value="">— select —</option>
        {options.map((o) => (
          <option key={JSON.stringify(o)} value={JSON.stringify(o)}>
            {String(o)}
          </option>
        ))}
      </select>
    );
  } else if (t === 'boolean') {
    control = <Switch id={id} checked={value === true} onCheckedChange={(c) => onChange(c)} aria-label={schema.title ?? name} />;
  } else if (t === 'number' || t === 'integer') {
    control = <Input id={id} type="number" aria-invalid={!!error} step={t === 'integer' ? 1 : 'any'} value={typeof value === 'number' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />;
  } else if (t === 'string') {
    control = (schema.maxLength ?? 0) > 200 || schema.format === 'multiline' ? (
      <Textarea id={id} aria-invalid={!!error} rows={4} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} />
    ) : (
      <Input id={id} aria-invalid={!!error} type={schema.format === 'email' ? 'email' : schema.format === 'uri' ? 'url' : 'text'} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} />
    );
  } else if (t === 'object' && schema.properties) {
    control = (
      <div className="rounded-md border p-2">
        <SchemaForm schema={schema} value={value} onChange={onChange} errors={errors} path={path} />
      </div>
    );
  } else if (t === 'array' && schema.items) {
    const arr = Array.isArray(value) ? value : [];
    control = (
      <div className="flex flex-col gap-1.5">
        {arr.map((v, i) => (
          <div key={i} className="flex items-start gap-1">
            <div className="flex-1">
              <SchemaForm schema={schema.items!} value={v} onChange={(nv) => onChange(arr.map((x, j) => (j === i ? nv : x)))} errors={errors} path={`${path}/${i}`} />
            </div>
            <Button size="icon-sm" variant="ghost" aria-label={`Remove item ${i + 1}`} onClick={() => onChange(arr.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button size="sm" variant="outline" className="self-start" onClick={() => onChange([...arr, undefined])}>
          <Plus /> Add item
        </Button>
      </div>
    );
  } else {
    // Unsupported construct: lossless raw JSON editing.
    control = <RawJson id={id} value={value} onChange={onChange} />;
  }
  return (
    <div className="flex flex-col gap-1">
      {label}
      {control}
      {help}
      {err}
    </div>
  );
}

function RawJson({ id, value, onChange }: { id: string; value: unknown; onChange: (v: unknown) => void }) {
  return (
    <Textarea
      id={id}
      rows={3}
      className="font-mono text-xs"
      defaultValue={value === undefined ? '' : JSON.stringify(value, null, 2)}
      onBlur={(e) => {
        const t = e.target.value.trim();
        if (!t) return onChange(undefined);
        try {
          onChange(JSON.parse(t));
          e.target.setCustomValidity('');
        } catch {
          e.target.setCustomValidity('Invalid JSON');
          e.target.reportValidity();
        }
      }}
    />
  );
}
