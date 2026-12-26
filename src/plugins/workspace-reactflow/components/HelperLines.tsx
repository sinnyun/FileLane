import type { CSSProperties } from 'react';
import { ViewportPortal } from '@xyflow/react';
import type { AssistGuide } from '@core/services/assist.service';

export function HelperLines({ guides }: { guides: readonly AssistGuide[] }) {
  if (guides.length === 0) {
    return null;
  }
  return (
    <ViewportPortal>
      {guides.map((guide, index) => {
        const length = Math.max(0, guide.to - guide.from);
        const style: CSSProperties =
          guide.axis === 'x'
            ? { position: 'absolute', left: guide.value, top: guide.from, width: 1, height: length }
            : {
                position: 'absolute',
                left: guide.from,
                top: guide.value,
                width: length,
                height: 1,
              };
        return (
          <div
            key={`${guide.axis}-${guide.value}-${index}`}
            className={`fl-rf-guide fl-rf-guide--${guide.axis}`}
            style={style}
            data-guide-axis={guide.axis}
            data-guide-value={guide.value}
          />
        );
      })}
    </ViewportPortal>
  );
}
