import { ArrowLeftIcon, ArrowRightIcon, LayersIcon, GridIcon, SettingsIcon } from '@shared/icons';
import { MiddleEllipsis } from './MiddleEllipsis';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { VirtualScrollGrid } from './VirtualScrollGrid';
import './FileCoverFlow.css';

const layoutKey = 'filelane.versionPeek.layout';

function initialLayout() {
  try {
    return window.sessionStorage.getItem(layoutKey) === 'grid';
  } catch {
    return false;
  }
}

function formatLabel(file: FileCover) {
  const ext = file.format || (file.name.includes('.') ? file.name.split('.').pop() : '') || 'FILE';
  return ext.toUpperCase().slice(0, 6);
}

export interface FileCover {
  id: string;
  name: string;
  url?: string | null;
  color?: string;
  format?: string;
  caption?: string;
}

interface Props<T> {
  items: readonly T[];
  cover: (item: T) => FileCover;
  variant?: 'mini' | 'compact' | 'full';
  /** Let a real canvas own wheel input when the cover cannot advance. */
  canvasWheelBoundary?: boolean;
  selectedId?: string;
  cardClass?: string;
  onChoose?: (item: T, event?: MouseEvent<HTMLElement>) => void;
  cardData?: (item:T) => Record<string,string|undefined>;
  revealId?:string;
  onContextMenu?: (item:T,event:MouseEvent<HTMLButtonElement>)=>void;
  onOpen?: (item: T, event: MouseEvent<HTMLButtonElement>) => void;
  onDragFile?: (item: T, event: PointerEvent<HTMLButtonElement>) => void;
  onVisible?: (items: readonly T[]) => void;
  onEnd?: () => void;
  renderOverlay?: (item: T) => ReactNode;
  renderDetails?: (item: T) => ReactNode;
  renderActions?: (item: T) => ReactNode;
}

const palette = [
  '#b63878',
  '#4264a6',
  '#ac7217',
  '#187d89',
  '#bf5c23',
  '#6847aa',
  '#b73938',
  '#a46b1a',
  '#526075',
];

export function FileCoverFlow<T>({
  items,
  cover,
  selectedId,
  cardData,
  revealId,
  variant = 'full',
  canvasWheelBoundary = false,
  onChoose,
  onOpen,
  onContextMenu,
  onDragFile,
  onVisible,
  onEnd,
  renderOverlay,
  renderDetails,
  renderActions,
  cardClass,
}: Props<T>) {
  const [localId, setLocalId] = useState<string>();
  const [lastReveal,setLastReveal]=useState<string>();
  if(lastReveal!==revealId){setLastReveal(revealId);if(revealId)setLocalId(revealId);}
  const [loop, setLoop] = useState(true);
  const [reflect, setReflect] = useState(false);
  const [angle, setAngle] = useState(75);
  const [scale, setScale] = useState(0.85);
  const [settings, setSettings] = useState(false);
  const lastWheel = useRef(-Infinity);
  const stackScene=useRef<HTMLDivElement>(null);
  const mini = variant === 'mini';
  const full = variant === 'full';
  const [grid, setGrid] = useState(() => full && initialLayout());
  const gridColumns = useRef(5);
  const focusSelection = useRef(false);
  const switchLayout = (next: boolean) => {
    setGrid(next);
    try {
      window.sessionStorage.setItem(layoutKey, next ? 'grid' : 'stack');
    } catch {
      // Layout switching works without browser storage.
    }
  };
  const count = items.length;
  const id = selectedId ?? localId;
  const current = id
    ? Math.max(
        0,
        items.findIndex((item) => cover(item).id === id),
      )
    : 0;
  const radius = mini ? 2 : 4;
  const first = Math.max(-radius, loop ? -Math.floor((count - 1) / 2) : -current);
  const last = Math.min(radius, loop ? Math.floor(count / 2) : count - current - 1);
  useEffect(() => {
    if (!grid && onVisible && count) {
      const visible: T[] = [];
      for (let i = first; i <= last; i++) visible.push(items[(current + i + count) % count]!);
      onVisible(visible);
    }
  }, [grid, count, current, items, first, last, onVisible]);

  const choose = useCallback((index: number, event?: MouseEvent<HTMLElement>) => {
    if (!count || ((grid || !loop) && (index < 0 || index >= count))) return;
    const next = (index + count) % count;
    const item = items[next]!;
    if (!selectedId) setLocalId(cover(item).id);
    onChoose?.(item,event);
    if (next >= count - radius) onEnd?.();
  },[count,grid,loop,items,selectedId,cover,onChoose,radius,onEnd]);

  useLayoutEffect(()=>{
    const scene=stackScene.current;
    if(!canvasWheelBoundary||mini||grid||!scene||count<2)return;
    // A DOM listener here precedes XYFlow's d3 bubbling listener. Preserve
    // finite wheel navigation without making the first/last cover a zoom trap.
    const wheel=(e:WheelEvent)=>{
      if(e.ctrlKey||e.metaKey||e.defaultPrevented)return;
      const delta=Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY;
      const next=current+Math.sign(delta);
      if(!delta||next<0||next>=count)return;
      e.stopPropagation();
      if(e.cancelable)e.preventDefault();
      if(e.timeStamp-lastWheel.current>160){lastWheel.current=e.timeStamp;choose(next);}
    };
    scene.addEventListener('wheel',wheel,{passive:false});
    return()=>scene.removeEventListener('wheel',wheel);
  },[canvasWheelBoundary,mini,grid,count,current,choose]);

  if (!count) return null;
  const active = items[current]!;
  const selected = cover(active);
  const renderButton = (entry: T, index: number, file: FileCover, content: ReactNode) => {
    const isActive = index === current;
    const canvasCover = !full && isActive && !onDragFile;
    return (
      <button
        type="button"
        className={
          grid
            ? 'fl-cover-tile nodrag nopan'
            : 'fl-cover-face' + (canvasCover ? '' : ' nodrag nopan')
        }
        {...cardData?.(entry)}
        data-vpeek-file={file.id}
        title={file.name}
        aria-label={file.name}
        aria-pressed={isActive}
        tabIndex={grid && !isActive ? -1 : undefined}
        ref={
          grid && isActive
            ? (node) => {
                if (node && focusSelection.current) {
                  node.focus({ preventScroll: true });
                  focusSelection.current = false;
                }
              }
            : undefined
        }
        onContextMenu={onContextMenu?event=>onContextMenu(entry,event):undefined}
        onPointerDown={(event) => onDragFile?.(entry, event)}
        onClick={(event) => {
          if (!canvasCover) event.stopPropagation();
          choose(index,event);
        }}
        onDoubleClick={(event) => {
          if (onOpen) {
            event.stopPropagation();
            onOpen(entry, event);
          }
        }}
      >
        {content}
      </button>
    );
  };

  const renderStack = () => {
    // Keep the exposed strip wide enough to grab, even at steep angles.
    const cards: ReactNode[] = [];
    const span = Math.max(1, Math.abs(first), last);
    const projection = Math.cos((angle * Math.PI) / 180) * scale;
    const step = Math.max(0.28, projection * 0.82);
    const reach = 0.5 + step * (span - 1) + projection * 0.45 + Math.max(projection, 0.42) * 0.57;
    for (let offset = first; offset <= last; offset++) {
      const index = (current + offset + count) % count;
      const entry = items[index]!;
      const file = cover(entry);
      const distance = Math.abs(offset);
      const shift = offset
        ? Math.sign(offset) * (0.5 + step * (distance - 1) + projection * 0.45)
        : 0;
      const style = {
        '--cover-color': file.color || palette[index % palette.length],
        '--cover-shift': shift * 100 + '%',
        '--cover-turn': -Math.sign(offset) * angle + 'deg',
        '--cover-scale': offset ? scale : 1,
        '--cover-stretch': offset ? Math.max(1, 0.42 / projection) : 1,
        zIndex: 5 - distance,
      } as CSSProperties;
      const content = file.url ? (
        <img src={file.url} alt="" draggable={false} />
      ) : (
        <>
          <span className="fl-cover-format">{formatLabel(file)}</span>
          {!mini && <MiddleEllipsis className="fl-cover-label" text={file.caption??file.name} title={file.name} aria-label={file.name}/> }
        </>
      );
      cards.push(
        <div
          key={file.id}
          className={'fl-cover-slot ' + (cardClass ?? '')}
          style={style}
          data-offset={offset}
        >
          {mini ? (
            <span className="fl-cover-face">{content}</span>
          ) : (
            renderButton(entry, index, file, content)
          )}
          {!offset && renderOverlay?.(entry)}
        </div>,
      );
    }

    return (
      <div
        ref={stackScene}
        className={'fl-cover-scene'+(canvasWheelBoundary?'':' nowheel')}
        data-folder-wheel-deck={canvasWheelBoundary&&!mini?'' : undefined}
        data-wheel-next={canvasWheelBoundary&&!mini&&current<count-1?'true':undefined}
        data-wheel-previous={canvasWheelBoundary&&!mini&&current>0?'true':undefined}
        data-reflect={reflect}
        style={{ '--cover-width': (count === 1 ? 90 : 46 / reach) + 'cqw' } as CSSProperties}
        onWheel={
          mini || canvasWheelBoundary
            ? undefined
            : (e) => {
                if (e.ctrlKey || e.metaKey) return;
                e.stopPropagation();
                const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                if (delta && e.timeStamp - lastWheel.current > 160) {
                  lastWheel.current = e.timeStamp;
                  choose(current + Math.sign(delta));
                }
              }
        }
      >
        {cards}
      </div>
    );
  };
  const navigation = !mini && (
    <div
      className="fl-cover-nav nodrag nopan"
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {full && (
        <div className="fl-cover-layout" role="group" aria-label="文件显示方式">
          <button type="button" aria-pressed={!grid} onClick={() => switchLayout(false)}>
            <LayersIcon size={14} />堆叠
          </button>
          <button type="button" aria-pressed={grid} onClick={() => switchLayout(true)}>
            <GridIcon size={14} />网格
          </button>
        </div>
      )}
      <button
        type="button"
        aria-label="上一张"
        disabled={count < 2 || ((grid || !loop) && !current)}
        onClick={() => choose(current - 1)}
      >
        <ArrowLeftIcon size={16} />
      </button>
      {!full && (
        <MiddleEllipsis className="fl-cover-filename" text={selected.name} style={{flex:"1 1 0"}}/>
      )}
      <span className="fl-cover-count">
        {current + 1} / {count}
      </span>
      <button
        type="button"
        aria-label="下一张"
        disabled={count < 2 || ((grid || !loop) && current === count - 1)}
        onClick={() => choose(current + 1)}
      >
        <ArrowRightIcon size={16} />
      </button>
      {full && (
        <>
          <button type="button" disabled={current === count - 1} onClick={() => choose(count - 1)}>
            <ArrowRightIcon size={14} />末张
          </button>
          {!grid && (
            <button type="button" aria-expanded={settings} onClick={() => setSettings(!settings)}>
              <SettingsIcon size={14} />视图
            </button>
          )}
        </>
      )}
    </div>
  );

  return (
    <div
      className={'fl-cover-flow is-' + variant}
      aria-hidden={mini || undefined}
      onKeyDown={(e) => {
        if (mini || e.target instanceof HTMLInputElement) return;
        const keys: Record<string, number> = {
          ArrowLeft: grid ? Math.max(0, current - 1) : current - 1,
          ArrowRight: grid ? Math.min(count - 1, current + 1) : current + 1,
          Home: 0,
          End: count - 1,
        };
        if (grid) {
          keys.ArrowUp = Math.max(0, current - gridColumns.current);
          keys.ArrowDown = Math.min(count - 1, current + gridColumns.current);
        }
        const index = keys[e.key];
        if (index !== undefined) {
          e.preventDefault();
          e.stopPropagation();
          if (grid && e.target instanceof HTMLElement && e.target.closest('.fl-cover-tile')) {
            focusSelection.current = index >= 0 && index < count && index !== current;
          }
          choose(index);
        }
      }}
    >
      {full && navigation}
      {grid ? (
        <VirtualScrollGrid
          items={items}
          columns={5}
          minItemWidth={108}
          rowHeight={112}
          gap={6}
          overscanRows={1}
          revealIndex={current}
          className={'fl-cover-grid'+(canvasWheelBoundary?'':' nowheel')+' nodrag nopan'}
          getKey={(entry) => cover(entry).id}
          onVisibleItemsChange={onVisible}
          onViewportStatsChange={(stats) => {
            gridColumns.current = stats.columns;
          }}
          renderItem={(entry, index) => {
            const file = cover(entry);
            return renderButton(
              entry,
              index,
              file,
              <>
                <span
                  className="fl-cover-thumb"
                  style={
                    {
                      '--cover-color': file.color || palette[index % palette.length],
                    } as CSSProperties
                  }
                >
                  {file.url ? (
                    <img src={file.url} alt="" draggable={false} />
                  ) : (
                    <span className="fl-cover-format">{formatLabel(file)}</span>
                  )}
                </span>
                <MiddleEllipsis className="fl-cover-tile-name" dir="auto" text={file.name}/>
              </>,
            );
          }}
        />
      ) : (
        renderStack()
      )}
      {!mini && (
        <>
          {full && (
            <div className="fl-cover-description" aria-live="polite">
              <strong title={selected.name}><MiddleEllipsis text={selected.name}/></strong>
              {renderDetails?.(active)}
            </div>
          )}
          {!full && navigation}
          {full && !grid && settings && (
            <div className="fl-cover-settings">
              <label>
                <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
                循环
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={reflect}
                  onChange={(e) => setReflect(e.target.checked)}
                />
                倒影
              </label>
              <label>
                侧角
                <input
                  type="range"
                  aria-label="侧角"
                  min="45"
                  max="76"
                  value={angle}
                  onChange={(e) => setAngle(+e.target.value)}
                />
                {angle}°
              </label>
              <label>
                侧卡比例
                <input
                  type="range"
                  aria-label="侧卡比例"
                  min="0.7"
                  max="0.95"
                  step="0.01"
                  value={scale}
                  onChange={(e) => setScale(+e.target.value)}
                />
                {scale.toFixed(2)}
              </label>
            </div>
          )}
          {renderActions?.(active)}
        </>
      )}
    </div>
  );
}
