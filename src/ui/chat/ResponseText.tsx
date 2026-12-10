// An assistant reply's text (roadmap milestone 14, docs/GENERATIVE-UI.md section 7): Markdown, with
// ```openui-lang blocks rendered as interfaces. A reply without blocks takes the same path as before
// (one Markdown segment), so its output is unchanged.
import { memo, useMemo } from 'react';
import { itemKey } from '../../client/activity.ts';
import { splitResponse } from '../../client/openui-split.ts';
import type { TimelineItem } from '../../client/reducer.ts';
import { LIMITS, OpenUIBlock } from '../../openui/Renderer.tsx';
import { useSettings } from '../../stores/settings.ts';
import { Markdown } from '../Markdown.tsx';
import { linkClicked } from './TimelineItems.tsx';

/** `plain` defaults to the setting genUi.render (View menu "Interfaces: Plain"). */
export const ResponseText = memo(function ResponseText({ item, plain: plainProp }: { item: Extract<TimelineItem, { kind: 'assistant' }>; plain?: boolean }) {
  const plainSetting = useSettings((s) => s.settings.genUi.render === 'plain');
  const plain = plainProp ?? plainSetting;
  const segments = useMemo(() => splitResponse(item.text), [item.text]);
  const responseKey = itemKey(item);
  if (segments.length === 1 && segments[0]!.kind === 'markdown') return <Markdown text={item.text} onLink={linkClicked} />;
  return (
    <>
      {segments.map((s, i) =>
        s.kind === 'markdown' ? (
          <Markdown key={`md${i}`} text={s.text} onLink={linkClicked} />
        ) : (
          <OpenUIBlock
            key={`${responseKey}#${s.index}`}
            source={s.source}
            closed={s.closed}
            done={item.done}
            blockKey={`${responseKey}#${s.index}`}
            responseKey={responseKey}
            plain={plain}
            overLimit={s.index >= LIMITS.blocksPerMessage}
          />
        ),
      )}
    </>
  );
});
