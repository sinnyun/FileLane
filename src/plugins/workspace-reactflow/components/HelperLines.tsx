import {
  useState,
  useImperativeHandle,
  type Ref,
  type Dispatch,
  type SetStateAction,
  type CSSProperties,
} from 'react';
import { ViewportPortal } from '@xyflow/react';
import type { AssistGuide } from '@core/services/assist.service';

export type GuideSetter = Dispatch<SetStateAction<AssistGuide[]>>;
export function GuideLayer({ ref }: { ref: Ref<GuideSetter> }) {
  const [guides, setGuides] = useState<AssistGuide[]>([]);
  useImperativeHandle(ref, () => setGuides, []);
  return <HelperLines guides={guides} />;
}

export function HelperLines({ guides }: { guides: readonly AssistGuide[] }) {
  if (guides.length === 0) {
    return null;
  }
  return (
    <ViewportPortal>
      {guides.map((guide, index) => {
        const length = Math.max(0, guide.to - guide.from);
        const vertical = guide.axis === 'x';
        const x = vertical ? guide.value : guide.from;
        const y = vertical ? guide.from : guide.value;
        const style: CSSProperties = {
          position: 'absolute',
          left: 0,
          top: 0,
          width: vertical ? 1 : length,
          height: vertical ? length : 1,
          transform: `translate3d(${x}px, ${y}px, 0)`,
        };
        return (
          <div
            key={`${guide.axis}-${index}`}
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
