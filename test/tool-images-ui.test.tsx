// @vitest-environment jsdom
// Roadmap 0.8 milestone 18: a screenshot in a tool result shows as a thumbnail in the tool call's
// details and opens full size on click; an SVG "image" is not shown.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
import type { TimelineItem } from '../src/client/reducer.ts';
import { ToolBody } from '../src/ui/chat/TimelineItems.tsx';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';

afterEach(cleanup);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const tool = (result: unknown) => ({
  id: 't1', sessionId: 's1', attribution: 'main' as never, agent: 'root', receivedAt: 0, kind: 'tool', toolCallId: 'c1', name: 'agent_browser_screenshot', category: null,
  definition: null, argsText: '{}', args: {}, argsValid: true, output: '', outputTruncated: false,
  response: 'Saved /x/shot.png', result, isError: false, status: 'done', confirmationMetadata: null, blockedMessage: null,
}) as Extract<TimelineItem, { kind: 'tool' }>;

test('thumbnail, then full size in a dialog', () => {
  render(<TooltipProvider><ToolBody item={tool({ output: 'Saved', images: [{ data: PNG, mimeType: 'image/png' }] })} /></TooltipProvider>);
  const thumb = screen.getByAltText('Image 1 from agent_browser_screenshot') as HTMLImageElement;
  expect(thumb.src).toBe(`data:image/png;base64,${PNG}`);
  fireEvent.click(screen.getByLabelText('Open image 1 of agent_browser_screenshot'));
  expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`);
});

test('no images, or only an SVG: nothing shown', () => {
  render(<TooltipProvider><ToolBody item={tool({ images: [{ data: 'PHN2Zz4=', mimeType: 'image/svg+xml' }] })} /></TooltipProvider>);
  expect(screen.queryByText('Image')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
});
