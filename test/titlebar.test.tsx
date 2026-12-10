// @vitest-environment jsdom
// The frameless window's own title bar and resize grips (src/ui/TitleBar.tsx): buttons, close through
// the app, dragging, double click, the maximized state, and which edges resize on which platform.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { windowsControls, type WindowControls } from '../src/platform/window.ts';
import { AppErrorBoundary } from '../src/ui/ErrorBoundary.tsx';
import { MIN_HEIGHT, MIN_WIDTH, ResizeGrips, resizedRect, WindowFrame } from '../src/ui/TitleBar.tsx';

afterEach(cleanup);

function fake(maximized = false) {
  const calls: string[] = [];
  const state = { maximized, pos: { x: 100, y: 50 } };
  const controls: WindowControls = {
    minimize: async () => void calls.push('minimize'),
    maximize: async () => {
      calls.push('maximize');
      state.maximized = true;
    },
    unmaximize: async () => {
      calls.push('unmaximize');
      state.maximized = false;
    },
    isMaximized: async () => state.maximized,
    beginDrag: async (x, y, ox, oy) => void calls.push(`drag ${x},${y} from ${ox},${oy}`),
    setSize: async (w, h) => void calls.push(`size ${w}x${h}`),
    move: async (x, y) => void calls.push(`move ${x},${y}`),
    getPosition: async () => state.pos,
  };
  return { controls, calls, state };
}

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

describe('TitleBar', () => {
  it('minimizes, maximizes and restores, and the button follows the state', async () => {
    const { controls, calls } = fake();
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize window' }));
    await flush();
    act(() => void window.dispatchEvent(new Event('resize')));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Restore window' }));
    await flush();
    expect(calls).toEqual(['minimize', 'maximize', 'unmaximize']);
  });

  it('shows Restore when the window starts maximized', async () => {
    const { controls } = fake(true);
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    await flush();
    expect(screen.getByRole('button', { name: 'Restore window' })).toBeTruthy();
  });

  it('closes through the app, not the window', () => {
    const { controls, calls } = fake();
    const onClose = vi.fn();
    render(<WindowFrame controls={controls} support="full" onClose={onClose} onError={() => {}}>page</WindowFrame>);
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });

  it('drags the window once the pointer moves on the bar, not from a button or a still press', async () => {
    const { controls, calls } = fake();
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    const bar = screen.getByTestId('title-bar');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Minimize window' }), { button: 0, screenX: 5, screenY: 5 });
    fireEvent.pointerMove(bar, { buttons: 1, screenX: 50, screenY: 5 });
    fireEvent.pointerDown(bar, { button: 2, screenX: 5, screenY: 5 });
    fireEvent.pointerMove(bar, { buttons: 2, screenX: 50, screenY: 5 });
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12, clientX: 290, clientY: 12 });
    fireEvent.pointerMove(bar, { buttons: 1, screenX: 302, screenY: 13 });
    await flush();
    expect(calls).toEqual([]);
    fireEvent.pointerMove(bar, { buttons: 1, screenX: 310, screenY: 14 });
    fireEvent.pointerMove(bar, { buttons: 1, screenX: 330, screenY: 20 });
    await flush();
    expect(calls).toEqual(['drag 310,14 from 290,12']);
  });

  it('follows the pointer off the bar, so a quick flick still drags, without capturing it', async () => {
    const { controls, calls } = fake();
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    const bar = screen.getByTestId('title-bar');
    const captured: number[] = [];
    bar.setPointerCapture = (id: number) => void captured.push(id);
    fireEvent.pointerDown(bar, { button: 0, pointerId: 7, screenX: 300, screenY: 12, clientX: 300, clientY: 12 });
    fireEvent.pointerMove(document.body, { buttons: 1, pointerId: 7, screenX: 350, screenY: 90 });
    fireEvent.pointerMove(document.body, { buttons: 1, pointerId: 7, screenX: 400, screenY: 120 });
    await flush();
    expect(calls).toEqual(['drag 350,90 from 300,12']);
    expect(captured).toEqual([]);
  });

  it('after a drag, a lone release and one press make a double click; a triple click toggles once', async () => {
    const { controls, calls } = fake();
    const now = vi.spyOn(Date, 'now');
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    const bar = screen.getByTestId('title-bar');
    now.mockReturnValue(900);
    fireEvent.pointerDown(bar, { button: 0, screenX: 200, screenY: 12 });
    fireEvent.pointerMove(bar, { buttons: 1, screenX: 260, screenY: 12 }); // the drag; no release comes
    now.mockReturnValue(1000);
    fireEvent.pointerUp(bar, { button: 0, screenX: 300, screenY: 12 }); // its press went to the drag
    now.mockReturnValue(1150);
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerUp(bar, { button: 0, screenX: 300, screenY: 12 });
    await flush();
    expect(calls).toEqual(['drag 260,12 from 0,0', 'maximize']);
    now.mockReturnValue(1300); // a third press of a triple click is not another double click
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerUp(bar, { button: 0, screenX: 300, screenY: 12 });
    await flush();
    expect(calls).toEqual(['drag 260,12 from 0,0', 'maximize']);
    now.mockRestore();
  });

  it('does not drag after the button was released', async () => {
    const { controls, calls } = fake();
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    const bar = screen.getByTestId('title-bar');
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerUp(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerMove(bar, { buttons: 0, screenX: 400, screenY: 12 });
    fireEvent.pointerMove(bar, { buttons: 1, screenX: 500, screenY: 12 });
    await flush();
    expect(calls).toEqual([]);
  });

  it('toggles maximize on a double press in the same place, not on two far apart', async () => {
    const { controls, calls } = fake();
    const now = vi.spyOn(Date, 'now');
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    const bar = screen.getByTestId('title-bar');
    now.mockReturnValue(1000);
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerUp(bar, { button: 0 });
    now.mockReturnValue(1200);
    fireEvent.pointerDown(bar, { button: 0, screenX: 301, screenY: 12 });
    await flush();
    expect(calls).toEqual(['maximize']);
    now.mockReturnValue(5000);
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerUp(bar, { button: 0 });
    now.mockReturnValue(5200);
    fireEvent.pointerDown(bar, { button: 0, screenX: 600, screenY: 12 });
    now.mockReturnValue(5300);
    fireEvent.pointerDown(bar, { button: 0, screenX: 600, screenY: 12 });
    await flush();
    expect(calls).toEqual(['maximize', 'unmaximize']);
    now.mockRestore();
  });
});

describe('window permissions', () => {
  it('the config is frameless and allows every window call the app makes', () => {
    const config = JSON.parse(readFileSync('neutralino.config.json', 'utf8'));
    expect(config.modes.window.borderless).toBe(true);
    const source = readFileSync('src/platform/window.ts', 'utf8');
    const used = new Set([...source.matchAll(/(?:nwin|native)\.(\w+)\(/g)].map((m) => `window.${m[1]}`));
    used.add('window.getSize'); // the library's setSize reads the size first
    expect(used.size).toBeGreaterThan(8);
    for (const m of used) expect(config.nativeAllowList, m).toContain(m);
  });
});

describe('resizedRect', () => {
  const start = { x: 100, y: 50, width: 800, height: 600 };
  it('grows right and down in place', () => {
    expect(resizedRect('se', start, 40, 30)).toEqual({ x: 100, y: 50, width: 840, height: 630 });
  });
  it('keeps the right and bottom edges fixed when the left or top edge moves', () => {
    expect(resizedRect('nw', start, 40, 30)).toEqual({ x: 140, y: 80, width: 760, height: 570 });
  });
  it('never goes below the minimum size', () => {
    expect(resizedRect('se', start, -2000, -2000)).toEqual({ x: 100, y: 50, width: MIN_WIDTH, height: MIN_HEIGHT });
    expect(resizedRect('w', start, 2000, 0)).toEqual({ x: 100 + 800 - MIN_WIDTH, y: 50, width: MIN_WIDTH, height: 600 });
  });
});

describe('ResizeGrips', () => {
  const edges = (c: HTMLElement) => [...c.querySelectorAll('[data-edge]')].map((e) => e.getAttribute('data-edge')).sort();

  it('draws three on Wayland, eight on X11 and Windows', async () => {
    const { controls } = fake();
    for (const [support, want] of [['size-only', ['e', 's', 'se']], ['full', ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']]] as const) {
      const { container, unmount } = render(<ResizeGrips controls={controls} support={support} maximized={false} />);
      await flush();
      expect(edges(container)).toEqual(want);
      unmount();
    }
  });

  it('draws none while maximized', async () => {
    const { controls } = fake(true);
    const { container } = render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    await flush();
    expect(edges(container)).toEqual([]);
  });

  it('a release before the position is known leaves no resize armed', async () => {
    const { controls, calls } = fake();
    let answer: (p: { x: number; y: number }) => void = () => {};
    controls.getPosition = () => new Promise((r) => (answer = r));
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const { container } = render(<ResizeGrips controls={controls} support="full" maximized={false} />);
    await flush();
    const grip = container.querySelector('[data-edge="nw"]') as HTMLElement;
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1, screenX: 100, screenY: 50 });
    fireEvent.pointerUp(grip, { pointerId: 1, screenX: 100, screenY: 50 });
    answer({ x: 100, y: 50 });
    await flush();
    fireEvent.pointerMove(grip, { buttons: 0, pointerId: 1, screenX: 60, screenY: 30 });
    fireEvent.pointerUp(grip, { pointerId: 1, screenX: 60, screenY: 30 });
    await flush();
    expect(calls).toEqual([]);
  });

  it('resizes from the bottom-right corner and moves for the top-left one', async () => {
    const { controls, calls } = fake();
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const { container } = render(<ResizeGrips controls={controls} support="full" maximized={false} />);
    await flush();
    const grip = (e: string) => container.querySelector(`[data-edge="${e}"]`)!;
    for (const g of ['se', 'nw']) (grip(g) as HTMLElement).setPointerCapture = () => {};
    fireEvent.pointerDown(grip('se'), { button: 0, pointerId: 1, screenX: 900, screenY: 650 });
    await flush();
    fireEvent.pointerUp(grip('se'), { pointerId: 1, screenX: 950, screenY: 700 });
    fireEvent.pointerDown(grip('nw'), { button: 0, pointerId: 1, screenX: 100, screenY: 50 });
    await flush();
    fireEvent.pointerUp(grip('nw'), { pointerId: 1, screenX: 60, screenY: 30 });
    await flush();
    expect(calls).toEqual(['size 850x650', 'size 840x620', 'move 60,30']);
  });
});

describe('windowsControls', () => {
  function native(nativeMax = false) {
    const calls: string[] = [];
    const st = { x: 300, y: 150, w: 1980, h: 1275, nativeMax };
    const n = {
      minimize: async () => void calls.push('minimize'),
      maximize: async () => void calls.push('native maximize'),
      unmaximize: async () => {
        calls.push('native unmaximize');
        st.nativeMax = false;
      },
      isMaximized: async () => st.nativeMax,
      beginDrag: async (x?: number, y?: number) => void calls.push(`drag ${x},${y}`),
      setSize: async (o: { width?: number; height?: number; resizable?: boolean }) => {
        calls.push(`size ${o.width}x${o.height} resizable=${o.resizable}`);
        st.w = o.width ?? st.w;
        st.h = o.height ?? st.h;
      },
      move: async (x: number, y: number) => {
        calls.push(`move ${x},${y}`);
        st.x = x;
        st.y = y;
      },
      getPosition: async () => ({ x: st.x, y: st.y }),
      getSize: async () => ({ width: st.w, height: st.h }),
    };
    return { n, calls, st };
  }
  const area = () => ({ left: 0, top: 0, width: 2000, height: 1200 });

  it('maximizes to the work area in device pixels and restores the old place', async () => {
    const { n, calls } = native();
    const c = windowsControls(n as never, area, () => 1.5);
    await c.maximize();
    expect(await c.isMaximized()).toBe(true);
    await c.maximize();
    await c.unmaximize();
    expect(await c.isMaximized()).toBe(false);
    expect(calls).toEqual(['size 3000x1800 resizable=false', 'move 0,0', 'size 1980x1275 resizable=false', 'move 300,150']);
    expect(calls.some((x) => x.startsWith('native'))).toBe(false);
  });

  it('sizes and moves in CSS pixels without the thick frame', async () => {
    const { n, calls } = native();
    const c = windowsControls(n as never, area, () => 1.5);
    await c.setSize(800, 600);
    await c.move(10, 20);
    expect(await c.getPosition()).toEqual({ x: 10, y: 20 });
    expect(calls).toEqual(['size 1200x900 resizable=false', 'move 15,30']);
  });

  it('a drag of the maximized window restores it under the pointer first', async () => {
    const { n, calls } = native();
    const c = windowsControls(n as never, area, () => 1);
    await c.maximize();
    calls.length = 0;
    await c.beginDrag(1000, 10, 1000, 10); // the middle of the bar
    expect(await c.isMaximized()).toBe(false);
    expect(calls).toEqual(['size 1980x1275 resizable=false', 'move 10,0', 'drag 1000,10']);
  });

  it('undoes a native maximize (Aero Snap) natively', async () => {
    const { n, calls } = native(true);
    const c = windowsControls(n as never, area, () => 1);
    expect(await c.isMaximized()).toBe(true);
    await c.maximize();
    await c.unmaximize();
    expect(calls).toEqual(['native unmaximize']);
  });
});

describe('review fixes', () => {
  it('a screen that fails to render keeps the window controls', async () => {
    const { controls } = fake();
    const onClose = vi.fn();
    const Boom = () => {
      throw new Error('boom');
    };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <WindowFrame controls={controls} support="full" onClose={onClose} onError={() => {}}>
        <AppErrorBoundary onCopyDiagnostics={async () => {}} onReload={() => {}}>
          <Boom />
        </AppErrorBoundary>
      </WindowFrame>,
    );
    await flush();
    quiet.mockRestore();
    expect(screen.getByRole('alert').textContent).toContain('boom');
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Minimize window' })).toBeTruthy();
  });

  it('a release on the bar from a press elsewhere is not half a double click', async () => {
    const { controls, calls } = fake();
    const now = vi.spyOn(Date, 'now');
    render(<WindowFrame controls={controls} support="full" onClose={() => {}} onError={() => {}}><p>page</p></WindowFrame>);
    const bar = screen.getByTestId('title-bar');
    now.mockReturnValue(1000);
    fireEvent.pointerDown(screen.getByText('page'), { button: 0, screenX: 300, screenY: 200 });
    fireEvent.pointerUp(bar, { button: 0, screenX: 300, screenY: 12 });
    now.mockReturnValue(1100);
    fireEvent.pointerDown(bar, { button: 0, screenX: 300, screenY: 12 });
    fireEvent.pointerUp(bar, { button: 0, screenX: 300, screenY: 12 });
    await flush();
    expect(calls).toEqual([]);
    now.mockRestore();
  });

  function win() {
    const st = { x: 300, y: 150, w: 1980, h: 1275, failMove: false };
    const n = {
      minimize: async () => {},
      maximize: async () => {},
      unmaximize: async () => {},
      isMaximized: async () => false,
      beginDrag: async () => {},
      setSize: async (o: { width?: number; height?: number }) => {
        st.w = o.width ?? st.w;
        st.h = o.height ?? st.h;
      },
      move: async (x: number, y: number) => {
        if (st.failMove) throw { code: 'NE_X', message: 'move refused' };
        st.x = x;
        st.y = y;
      },
      getPosition: async () => ({ x: st.x, y: st.y }),
      getSize: async () => ({ width: st.w, height: st.h }),
    };
    return { st, c: windowsControls(n as never, () => ({ left: 0, top: 0, width: 2000, height: 1200 }), () => 1.5) };
  }

  it('Windows: a window snapped or moved by something else is no longer maximized', async () => {
    const { st, c } = win();
    await c.maximize();
    expect(await c.isMaximized()).toBe(true);
    Object.assign(st, { x: 0, y: 0, w: 1500, h: 1800 }); // Win+Left: half the screen
    expect(await c.isMaximized()).toBe(false);
    await c.unmaximize(); // nothing to restore
    expect(st).toMatchObject({ x: 0, y: 0, w: 1500, h: 1800 });
  });

  it('Windows: a maximize that fails is not shown as maximized', async () => {
    const { st, c } = win();
    st.failMove = true;
    await expect(c.maximize()).rejects.toMatchObject({ message: 'move refused' });
    st.failMove = false;
    Object.assign(st, { x: 300, y: 150, w: 1980, h: 1275 });
    expect(await c.isMaximized()).toBe(false);
  });

  it('Windows: the title bar learns the final state after a maximize', async () => {
    const { c } = win();
    render(<WindowFrame controls={c} support="full" onClose={() => {}} onError={() => {}}>page</WindowFrame>);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Maximize window' }));
    await flush();
    await flush();
    expect(screen.getByRole('button', { name: 'Restore window' })).toBeTruthy();
  });
});
