// @vitest-environment jsdom
// Roadmap 0.8 milestone 22, UI-REVIEW finding O1: a horizontal bar chart with a few rows was a thin
// strip (14-unit rows, 10-unit labels in a 600-unit-wide picture).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { HorizontalBarChart } from '../src/openui/charts.tsx';

afterEach(cleanup);

test('a horizontal bar chart with two rows is at least 120 units tall with labels of 12', () => {
  render(<HorizontalBarChart labels={['A very long category name', 'Short']} series={[{ category: 'Score', values: [8, 3] }]} />);
  const svg = screen.getByRole('img');
  const [, , , h] = svg.getAttribute('viewBox')!.split(' ').map(Number);
  expect(h).toBeGreaterThanOrEqual(120);
  const label = [...svg.querySelectorAll('text')].find((t) => t.textContent === 'Short')!;
  expect(Number(label.getAttribute('font-size'))).toBeGreaterThanOrEqual(12);
});
