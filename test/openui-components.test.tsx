// @vitest-environment jsdom
// Roadmap milestone 14 step 3: Docker Agent's OpenUI components render the fixtures (test/fixtures/openui/).
// Numbers are the roadmap's acceptance list: (12) charts and tables, (13) form fields, (35) theme.
import { Renderer } from '@openuidev/react-lang';
import { cleanup, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { parseBlock } from '../src/client/openui-text.ts';
import { appLibrary } from '../src/openui/components.tsx';
import { COMPONENT_NAMES } from '../src/openui/registry.ts';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';

export const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'openui', `${name}.openui`), 'utf8');

function show(source: string) {
  const errors: unknown[] = [];
  const r = render(
    <TooltipProvider>
      <Renderer response={source} library={appLibrary} onError={(e) => errors.push(...e)} />
    </TooltipProvider>,
  );
  return { ...r, errors };
}

afterEach(cleanup);

describe('Docker Agent OpenUI components', () => {
  test('every registered component has a renderer and every fixture parses without errors', () => {
    expect(Object.keys(appLibrary.components).sort()).toEqual([...COMPONENT_NAMES].sort());
    for (const f of ['table', 'status', 'charts', 'form', 'layout']) expect(parseBlock(fixture(f)).meta.errors, f).toEqual([]);
  });

  test('(12) Table: header, rows, number column, component cells', () => {
    const { container, errors } = show(fixture('table'));
    expect(errors).toEqual([]);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Language', 'Users (M)', 'State']);
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByText('15.7').className).toContain('text-right');
    expect(within(table).getByText('rising')).toBeTruthy();
    // Markdown in TextContent goes through Docker Agent's renderer.
    expect(container.querySelector('strong')?.textContent).toBe('languages');
  });

  test('(12) Metric, Progress, KeyValue, Finding', () => {
    const { errors } = show(fixture('status'));
    expect(errors).toEqual([]);
    expect(screen.getByText('Server db1')).toBeTruthy();
    expect(screen.getByText('91').className).toContain('text-destructive');
    expect(screen.getByRole('progressbar', { name: 'Backup' }).getAttribute('aria-valuenow')).toBe('64');
    expect(screen.getByText('db1.lan')).toBeTruthy();
    expect(screen.getByText('Disk almost full')).toBeTruthy();
    expect(screen.getByText('/var/lib/postgres')).toBeTruthy();
  });

  test('(12) BarChart, LineChart, PieChart, HorizontalBarChart, AreaChart, RadarChart draw SVG with the theme colours', () => {
    const { container, errors } = show(fixture('charts'));
    expect(errors).toEqual([]);
    const svgs = screen.getAllByRole('img');
    expect(svgs.map((s) => s.getAttribute('aria-label')!.split(':')[0])).toEqual(['Bar chart', 'Line chart', 'Pie chart', 'Horizontal bar chart', 'Area chart', 'Radar chart']);
    // Grouped bars: 2 series × 3 months minus the null value.
    expect(svgs[0]!.querySelectorAll('rect')).toHaveLength(5);
    expect(svgs[2]!.querySelectorAll('path')).toHaveLength(3);
    // (35) colours come from Docker Agent's variables, so light and dark follow the theme.
    const fills = [...container.querySelectorAll('rect, path, polygon')].map((e) => e.getAttribute('fill') ?? '').filter((f) => f && f !== 'none');
    expect(fills.length).toBeGreaterThan(0);
    for (const f of fills) expect(f).toMatch(/^var\(--/);
    expect(screen.getByText('Product B')).toBeTruthy();
  });

  test('(13) Form with Input, TextArea, Select, DatePicker, Slider, CheckBoxGroup, RadioGroup, SwitchGroup', () => {
    const { errors } = show(fixture('form'));
    expect(errors).toEqual([]);
    const form = screen.getByRole('form', { name: 'backup' });
    expect(within(form).getByLabelText('Job name').getAttribute('placeholder')).toBe('nightly');
    expect(within(form).getByLabelText('Notes').tagName).toBe('TEXTAREA');
    expect(within(form).getByRole('combobox', { name: 'Pick one' })).toBeTruthy();
    expect(within(form).getByLabelText('Start').getAttribute('type')).toBe('date');
    expect((within(form).getByRole('slider', { name: 'Copies' }) as HTMLInputElement).value).toBe('7');
    expect((within(form).getByRole('checkbox', { name: /Database/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByRole('checkbox', { name: /Files/ }) as HTMLInputElement).checked).toBe(false);
    expect((within(form).getByRole('radio', { name: /Full/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByRole('switch', { name: 'Compress' }) as HTMLInputElement).checked).toBe(true);
    expect(within(form).getByRole('button', { name: 'Save job' })).toBeTruthy();
  });

  test('layout and text components: Card, Tabs, Accordion, Steps, Callout, CodeBlock, TagBlock, ListBlock, Separator', () => {
    const { container, errors } = show(fixture('layout'));
    expect(errors).toEqual([]);
    expect(screen.getByText('Summary')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Tab one text')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More details' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Hidden detail')).toBeNull();
    expect(screen.getByText('Install')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Careful');
    expect(container.querySelector('pre code')?.textContent).toBe('const x = 1;');
    expect(screen.getByText('beta')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy();
    expect(container.querySelector('hr')).toBeTruthy();
  });
});
