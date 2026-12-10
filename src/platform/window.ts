import { window as nwin } from '@neutralinojs/lib';
import { getEnv } from './env';

/**
 * The window is frameless (neutralino.config.json `borderless`): the app draws its own title bar and
 * resize grips (src/ui/TitleBar.tsx). Facts from the 2026-12-10 probes on Neutralino 6.11:
 * - Linux (GTK): no resize borders. `setSize` works; `move` and `getPosition` work on X11 only (a
 *   Wayland client cannot place its window). `maximize` follows the desktop's work area.
 * - Windows: no resize borders either (no WS_THICKFRAME). `setSize` with `resizable: true` would add
 *   WS_THICKFRAME, which draws a white strip above the page, so it passes `resizable: false`. The
 *   native `maximize` of a window without a caption covers the taskbar, so maximize fills the work
 *   area instead. `setSize`, `move` and `getPosition` use device pixels there.
 * - `beginDrag` hands the move to the window manager.
 * - The library's `setSize` reads `window.getSize` first; without that permission its promise never
 *   settles (the allow list has both, pinned by test/titlebar.test.tsx).
 * All sizes and positions here are CSS pixels.
 */
export interface WindowControls {
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  unmaximize(): Promise<void>;
  isMaximized(): Promise<boolean>;
  /** Moves the window with the pointer, which is down at (screenX, screenY), offsetX into a window innerWidth wide. */
  beginDrag(screenX: number, screenY: number, offsetX: number, offsetY: number): Promise<void>;
  setSize(width: number, height: number): Promise<void>;
  move(x: number, y: number): Promise<void>;
  getPosition(): Promise<{ x: number; y: number }>;
}

const linuxControls: WindowControls = {
  minimize: () => nwin.minimize(),
  maximize: () => nwin.maximize(),
  unmaximize: () => nwin.unmaximize(),
  isMaximized: () => nwin.isMaximized(),
  beginDrag: (x, y) => nwin.beginDrag(x, y),
  setSize: (width, height) => nwin.setSize({ width, height }),
  move: (x, y) => nwin.move(x, y),
  getPosition: async () => {
    const p = await nwin.getPosition();
    return { x: p.x ?? 0, y: p.y ?? 0 };
  },
};

type Rect = { x: number; y: number; width: number; height: number };

/** Where the window is: the screen's work area (CSS px) in a window's coordinates. */
export interface WorkArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Windows controls; `native` and `screen` are parameters for the tests. */
export function windowsControls(
  native: Pick<typeof nwin, 'minimize' | 'maximize' | 'unmaximize' | 'isMaximized' | 'beginDrag' | 'setSize' | 'move' | 'getPosition' | 'getSize'>,
  workArea: () => WorkArea,
  scale: () => number,
): WindowControls {
  let restored: Rect | null = null; // set while the window fills the work area
  let placing = false; // a maximize or restore is moving the window (its resize events are ours)
  const dev = (v: number) => Math.round(v * scale());
  const css = (v: number) => v / scale();
  const place = async (r: Rect) => {
    placing = true;
    try {
      await native.setSize({ width: dev(r.width), height: dev(r.height), resizable: false });
      await native.move(dev(r.x), dev(r.y));
    } finally {
      placing = false;
    }
  };
  const current = async (): Promise<Rect> => {
    const p = await native.getPosition();
    const s = await native.getSize();
    return { x: css(p.x ?? 0), y: css(p.y ?? 0), width: css(s.width ?? 0), height: css(s.height ?? 0) };
  };
  // The window's own resize events can come while it is being placed; one more after the state is
  // final lets the title bar read it (useMaximized listens to resize).
  const changed = () => window.dispatchEvent(new Event('resize'));
  /** Within two device pixels (rounding at fractional scaling). */
  const fills = (r: Rect, a: WorkArea) =>
    [r.x - a.left, r.y - a.top, r.width - a.width, r.height - a.height].every((d) => Math.abs(d) * scale() <= 2);
  const self: WindowControls = {
    minimize: () => native.minimize(),
    async maximize() {
      if (restored) return;
      if (await native.isMaximized()) return;
      const before = await current();
      const a = workArea();
      await place({ x: a.left, y: a.top, width: a.width, height: a.height });
      restored = before;
      changed();
    },
    async unmaximize() {
      // Aero Snap can still maximize natively (over the taskbar); that one is undone natively.
      if (await native.isMaximized()) return native.unmaximize();
      const r = restored;
      if (!r) return;
      await place(r);
      restored = null;
      changed();
    },
    async isMaximized() {
      if (await native.isMaximized()) return true;
      if (!restored || placing) return restored !== null;
      // Snapped, moved or sized by something else (Win+arrows, another app): no longer maximized.
      if (!fills(await current(), workArea())) restored = null;
      return restored !== null;
    },
    async beginDrag(screenX, screenY, offsetX, offsetY) {
      const r = restored;
      if (r) {
        // Dragging a maximized window restores it under the pointer, as a native one does.
        restored = null;
        const ratio = Math.min(1, Math.max(0, offsetX / Math.max(1, workArea().width)));
        await place({ x: screenX - ratio * r.width, y: screenY - offsetY, width: r.width, height: r.height });
        changed();
      }
      await native.beginDrag(dev(screenX), dev(screenY));
    },
    setSize: (width, height) => native.setSize({ width: dev(width), height: dev(height), resizable: false }),
    move: (x, y) => native.move(dev(x), dev(y)),
    getPosition: async () => {
      const p = await native.getPosition();
      return { x: css(p.x ?? 0), y: css(p.y ?? 0) };
    },
  };
  return self;
}

function screenWorkArea(): WorkArea {
  const s = window.screen as Screen & { availLeft?: number; availTop?: number };
  return { left: s.availLeft ?? 0, top: s.availTop ?? 0, width: s.availWidth, height: s.availHeight };
}

export const windowControls: WindowControls =
  typeof window !== 'undefined' && window.NL_OS === 'Windows'
    ? windowsControls(nwin, screenWorkArea, () => window.devicePixelRatio || 1)
    : linuxControls;

/** Which window edges the app must draw resize grips for, and whether the left and top ones can move it. */
export type ResizeSupport = 'size-only' | 'full';

/** Windows and Linux X11 can move and size the window; Wayland only size it. */
export async function resizeSupport(): Promise<ResizeSupport> {
  if (window.NL_OS === 'Windows') return 'full';
  const wayland = (await getEnv('WAYLAND_DISPLAY')) !== '' && !(await getEnv('GDK_BACKEND')).startsWith('x11');
  return wayland ? 'size-only' : 'full';
}
