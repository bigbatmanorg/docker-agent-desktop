// A measuring probe for the checks of roadmap 0.5 milestone 13 (compact activity view), on only
// with DOCKER_AGENT_DESKTOP_PERF=1: while a chat's turn runs it records the time between animation frames; a few
// seconds after the turn ends it logs one line with the longest frame, the frames over 50 ms, the
// conversation's rows (all, and rendered by the virtualizer), its height and its DOM elements.
// Milestone 14 adds two lines: when a chat's history has loaded, the time until it is painted
// (two animation frames) with its rows and DOM elements; and after scrolling the conversation, the
// frames while it scrolled. Nothing else is recorded or sent anywhere.
import { useConversations } from '../stores/conversations.ts';
import { useSettings } from '../stores/settings.ts';

export function startPerfProbe(write: (line: string) => void): void {
  let frames: number[] = [];
  let recording = false;
  let last = 0;
  const tick = (t: number) => {
    if (recording && last) frames.push(t - last);
    last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const conversation = () => document.querySelector('[aria-label="Conversation"]');
  const summary = (fs: number[]) => `frames=${fs.length} longest=${fs.reduce((m, f) => Math.max(m, f), 0).toFixed(1)}ms over50=${fs.filter((f) => f > 50).length}`;
  const loaded = new Set<string>();
  useConversations.subscribe((s) => {
    for (const [id, e] of Object.entries(s.open)) {
      if (!e.historyLoaded || loaded.has(id)) continue;
      loaded.add(id);
      const t0 = performance.now();
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const log = conversation();
          write(`perf: history items=${e.history.length} paint=${(performance.now() - t0).toFixed(1)}ms rows=${log?.getAttribute('data-rows') ?? 0} rendered=${log?.querySelectorAll('[data-index]').length ?? 0} dom=${log?.querySelectorAll('*').length ?? 0} render=${useSettings.getState().settings.genUi.render}`);
        }),
      );
    }
  });
  let scrollFrames: number[] | null = null;
  let scrollLast = 0;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  const scrollTick = (t: number) => {
    if (!scrollFrames) return;
    if (scrollLast) scrollFrames.push(t - scrollLast);
    scrollLast = t;
    requestAnimationFrame(scrollTick);
  };
  document.addEventListener('scroll', (ev) => {
    if (!(ev.target instanceof Element) || !ev.target.matches('[aria-label="Conversation"]')) return;
    if (!scrollFrames) {
      scrollFrames = [];
      scrollLast = 0;
      requestAnimationFrame(scrollTick);
    }
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const fs = scrollFrames ?? [];
      scrollFrames = null;
      const log = conversation();
      write(`perf: scroll ${summary(fs)} top=${Math.round(log?.scrollTop ?? 0)} height=${log?.scrollHeight ?? 0}px dom=${log?.querySelectorAll('*').length ?? 0}`);
    }, 1500);
  }, true);
  let wasActive = false;
  useConversations.subscribe((s) => {
    const active = Object.values(s.open).some((e) => e.turn?.active);
    if (active && !wasActive) {
      frames = [];
      recording = true;
    }
    if (!active && wasActive) {
      // Measure until the activity has settled (hold and collapse), then report.
      setTimeout(() => {
        recording = false;
        const log = document.querySelector('[aria-label="Conversation"]');
        const longest = frames.reduce((m, f) => Math.max(m, f), 0);
        const mode = useSettings.getState().settings.chatView.mode;
        write(`perf: mode=${mode} frames=${frames.length} longest=${longest.toFixed(1)}ms over50=${frames.filter((f) => f > 50).length} rows=${log?.getAttribute('data-rows') ?? 0} rendered=${log?.querySelectorAll('[data-index]').length ?? 0} height=${log?.scrollHeight ?? 0}px dom=${log?.querySelectorAll('*').length ?? 0}`);
      }, 3000);
    }
    wasActive = active;
  });
}
