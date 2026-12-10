// The app's own title bar and resize grips for the frameless window (src/platform/window.ts).
import { Copy, Minus, Square, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { ResizeSupport, WindowControls } from '../platform/window.ts';
import { cn } from './utils.ts';

/** neutralino.config.json modes.window minWidth / minHeight. */
export const MIN_WIDTH = 400;
export const MIN_HEIGHT = 300;
const DOUBLE_CLICK_MS = 400;
/** Pixels the pointer moves before a press on the title bar becomes a drag. */
const DRAG_START = 4;
const errorText = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e));

export interface WindowFrameProps {
  controls: WindowControls;
  support: ResizeSupport;
  /** Closing goes through the app (it asks while a turn runs), not straight to the window. */
  onClose: () => void;
  /** A window call failed (it is logged; the window stays usable). */
  onError: (message: string) => void;
  children: ReactNode;
}

/**
 * The window around the app: outline, title bar, resize grips. It sits outside the app's error
 * boundary, so the window can still be moved and closed when a screen fails.
 */
export function WindowFrame({ controls, support, onClose, onError, children }: WindowFrameProps) {
  const maximized = useMaximized(controls, onError);
  return (
    // A frameless window has no outline of its own; a maximized one needs none.
    <div className={maximized ? 'flex h-full flex-col' : 'flex h-full flex-col border border-border'}>
      <TitleBar controls={controls} maximized={maximized} onClose={onClose} onError={onError} />
      <ResizeGrips controls={controls} support={support} maximized={maximized} onError={onError} />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

export interface TitleBarProps {
  controls: WindowControls;
  maximized: boolean;
  onClose: () => void;
  onError?: (message: string) => void;
  title?: string;
}

export function TitleBar({ controls, maximized, onClose, onError = () => {}, title = 'Docker Agent' }: TitleBarProps) {
  const fail = (what: string) => (e: unknown) => onError(`window: ${what} failed (${errorText(e)})`);
  const lastDown = useRef<{ t: number; x: number; y: number } | null>(null);
  const pressed = useRef<{ x: number; y: number; offsetX: number; offsetY: number } | null>(null);
  const downSeen = useRef(false);
  const afterDrag = useRef(false);
  const stopFollowing = useRef<() => void>(() => {});
  useEffect(() => () => stopFollowing.current(), []);
  // The first press or release anywhere after a drag ends the "press lost to the drag" window. The
  // bar's own handler runs first (React listens below the window).
  useEffect(() => {
    const clear = () => (afterDrag.current = false);
    window.addEventListener('pointerdown', clear);
    window.addEventListener('pointerup', clear);
    return () => {
      window.removeEventListener('pointerdown', clear);
      window.removeEventListener('pointerup', clear);
    };
  }, []);

  const toggleMaximize = useCallback(async () => {
    if (await controls.isMaximized()) await controls.unmaximize();
    else await controls.maximize();
  }, [controls]);

  // A press is a click until the pointer moves; then the window manager takes the move (beginDrag,
  // which also swallows the release). A double click is recognised from two presses in one place.
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    downSeen.current = true;
    const now = Date.now();
    const prev = lastDown.current;
    if (prev && now - prev.t < DOUBLE_CLICK_MS && Math.abs(e.screenX - prev.x) < DRAG_START && Math.abs(e.screenY - prev.y) < DRAG_START) {
      lastDown.current = null;
      pressed.current = null;
      toggleMaximize().catch(fail('maximize'));
      return;
    }
    lastDown.current = { t: now, x: e.screenX, y: e.screenY };
    pressed.current = { x: e.screenX, y: e.screenY, offsetX: e.clientX, offsetY: e.clientY };
    // A quick flick can leave the bar before the drag starts, so the moves are followed on the window.
    // (Pointer capture would do it too, but after the drag the next click would then go to the bar.)
    stopFollowing.current();
    const move = (ev: PointerEvent) => {
      const p = pressed.current;
      if (!p || (ev.buttons & 1) === 0) return stop();
      if (Math.abs(ev.screenX - p.x) < DRAG_START && Math.abs(ev.screenY - p.y) < DRAG_START) return;
      stop();
      lastDown.current = null;
      downSeen.current = false; // the window manager keeps this press's release
      afterDrag.current = true;
      controls.beginDrag(ev.screenX, ev.screenY, p.offsetX, p.offsetY).catch(fail('drag'));
    };
    const stop = () => {
      pressed.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      stopFollowing.current = () => {};
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    stopFollowing.current = stop;
  };
  // After a drag the page misses the next press (the release ends the drag it thinks is still on) and
  // sees only its release; on the bar, that release counts as the first press of a double click.
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    if (afterDrag.current && !downSeen.current && e.button === 0 && !(e.target as HTMLElement).closest('button')) {
      lastDown.current = { t: Date.now(), x: e.screenX, y: e.screenY };
    }
    downSeen.current = false;
  };

  return (
    <header
      className="flex h-8 shrink-0 select-none items-center border-b bg-sidebar"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      data-testid="title-bar"
    >
      <img src="/icons/appIcon.png" alt="" className="ml-2.5 size-4" draggable={false} />
      <span className="ml-2 flex-1 truncate text-xs font-medium text-muted-foreground">{title}</span>
      <WindowButton label="Minimize window" onClick={() => void controls.minimize().catch(fail('minimize'))}>
        <Minus />
      </WindowButton>
      <WindowButton label={maximized ? 'Restore window' : 'Maximize window'} onClick={() => void toggleMaximize().catch(fail('maximize'))}>
        {maximized ? <Copy className="-scale-x-100" /> : <Square />}
      </WindowButton>
      <WindowButton label="Close window" onClick={onClose} danger>
        <X />
      </WindowButton>
    </header>
  );
}

// Keyboard focus shows through the app-wide :focus-visible outline (src/ui/styles.css).
function WindowButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'inline-flex h-8 w-11 cursor-default items-center justify-center text-muted-foreground transition-colors [&_svg]:size-3.5',
        danger ? 'hover:bg-[#e81123] hover:text-white' : 'hover:bg-accent hover:text-accent-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Follows maximize and restore by any means (button, double click, keyboard, the window manager). */
export function useMaximized(controls: WindowControls, onError: (message: string) => void = () => {}): boolean {
  const [maximized, setMaximized] = useState(false);
  const report = useRef(onError);
  report.current = onError;
  useEffect(() => {
    let alive = true;
    let latest = 0;
    const update = () => {
      const ask = ++latest;
      controls.isMaximized().then(
        (m) => alive && ask === latest && setMaximized(m),
        (e: unknown) => report.current(`window: maximized state unknown (${errorText(e)})`),
      );
    };
    update();
    window.addEventListener('resize', update);
    return () => {
      alive = false;
      window.removeEventListener('resize', update);
    };
  }, [controls]);
  return maximized;
}

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type Rect = { x: number; y: number; width: number; height: number };
const SIZE_ONLY: Edge[] = ['e', 's', 'se'];
const ALL: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const PLACE: Record<Edge, string> = {
  n: 'top-0 left-1.5 right-1.5 h-[3px] cursor-n-resize',
  s: 'bottom-0 left-1.5 right-1.5 h-[3px] cursor-s-resize',
  e: 'right-0 top-1.5 bottom-1.5 w-[3px] cursor-e-resize',
  w: 'left-0 top-1.5 bottom-1.5 w-[3px] cursor-w-resize',
  ne: 'right-0 top-0 size-1.5 cursor-ne-resize',
  nw: 'left-0 top-0 size-1.5 cursor-nw-resize',
  se: 'right-0 bottom-0 size-2 cursor-se-resize',
  sw: 'left-0 bottom-0 size-1.5 cursor-sw-resize',
};

/** New window rectangle for a drag of `edge` by (dx, dy), kept at least MIN_WIDTH × MIN_HEIGHT. */
export function resizedRect(edge: Edge, start: Rect, dx: number, dy: number): Rect {
  let { x, y, width, height } = start;
  if (edge.includes('e')) width = Math.max(MIN_WIDTH, start.width + dx);
  if (edge.includes('s')) height = Math.max(MIN_HEIGHT, start.height + dy);
  if (edge.includes('w')) {
    width = Math.max(MIN_WIDTH, start.width - dx);
    x = start.x + start.width - width;
  }
  if (edge.includes('n')) {
    height = Math.max(MIN_HEIGHT, start.height - dy);
    y = start.y + start.height - height;
  }
  return { x, y, width, height };
}

/**
 * Resize edges, which a frameless window does not get from the system. On Wayland only the right
 * and bottom edges: the left and top ones would have to move the window.
 */
export function ResizeGrips({ controls, support, maximized, onError = () => {} }: { controls: WindowControls; support: ResizeSupport; maximized: boolean; onError?: (message: string) => void }) {
  const fail = (what: string) => (e: unknown) => onError(`window: ${what} failed (${errorText(e)})`);
  const press = useRef(0);
  const drag = useRef<{ edge: Edge; sx: number; sy: number; rect: Rect } | null>(null);
  // One resize at a time; while one runs, only the newest target waits (no queue builds up).
  const pending = useRef<{ r: Rect; from: Rect } | null>(null);
  const busy = useRef(false);
  useEffect(() => () => void (pending.current = null), []);
  if (maximized) return null;
  const edges = support === 'full' ? ALL : SIZE_ONLY;

  const pump = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (let next = pending.current; next; next = pending.current) {
        pending.current = null;
        await controls.setSize(next.r.width, next.r.height).catch(fail('resize'));
        if (next.r.x !== next.from.x || next.r.y !== next.from.y) await controls.move(next.r.x, next.r.y).catch(fail('move'));
      }
    } finally {
      busy.current = false;
    }
  };
  const aim = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    pending.current = { r: resizedRect(d.edge, d.rect, e.screenX - d.sx, e.screenY - d.sy), from: d.rect };
    void pump();
  };

  const down = (edge: Edge) => async (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const sx = e.screenX;
    const sy = e.screenY;
    const token = ++press.current;
    let pos = { x: 0, y: 0 };
    if (edge.includes('n') || edge.includes('w')) {
      try {
        pos = await controls.getPosition();
      } catch (err) {
        fail('position')(err);
        return;
      }
    }
    if (token !== press.current) return; // released (or pressed again) while the position was read
    drag.current = { edge, sx, sy, rect: { ...pos, width: window.innerWidth, height: window.innerHeight } };
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    if ((e.buttons & 1) === 0) {
      drag.current = null;
      return;
    }
    aim(e);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    press.current++;
    aim(e);
    drag.current = null;
  };

  return (
    <>
      {edges.map((edge) => (
        <div
          key={edge}
          aria-hidden
          data-edge={edge}
          className={cn('fixed z-[100]', PLACE[edge])}
          onPointerDown={(e) => void down(edge)(e)}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
      ))}
    </>
  );
}
