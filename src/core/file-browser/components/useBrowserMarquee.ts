import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { bindMarqueeSelection } from '@shared/marqueeSelection';

/** The same blank-area boundary used by the existing click/context menu path.
 * A file, inline rename, group heading or an actual control is never a marquee origin. */
export function isBrowserBackground(target: EventTarget | null): boolean {
  return !(target instanceof Element && target.closest(
    '.fl-fb-row, .fl-fb-card, thead, .fl-fb-group-heading, .fl-fb-load-more, input, textarea, select, button, a, [contenteditable=true]',
  ));
}

interface Options {
  enabled: boolean;
  scope: string;
  selection: ReadonlySet<string>;
  commit: (keys: string[]) => void;
}

/** During a box gesture paint the provisional selection, but do not send
 * selection events to the inspector, file operations or the other browser pane.
 * Only release commits the same existing selection state used by normal clicks. */
export function useBrowserMarquee(scroll: RefObject<HTMLDivElement | null>, options: Options): ReadonlySet<string> {
  const current = useRef(options);
  current.current = options;
  const [preview, setPreview] = useState<{scope:string;keys:ReadonlySet<string>}|null>(null);
  const { enabled, scope, selection } = options;
  useLayoutEffect(()=>{
    const viewport=scroll.current;
    if(!enabled||!viewport)return;
    return bindMarqueeSelection(viewport,{
      resolveViewport:event=>current.current.enabled&&isBrowserBackground(event.target)?viewport:null,
      itemSelector:'[data-marquee-key]',
      recordAllRendered:true,
      itemKey:element=>element.dataset.marqueeKey,
      getSelection:()=>current.current.selection,
      onSelectionChange:(keys,_viewport,phase)=>{
        if(phase==='preview')setPreview({scope:current.current.scope,keys:new Set(keys)});
        else {
          setPreview(null);
          if(phase==='commit')current.current.commit(keys);
        }
      },
      scope:()=>current.current.scope,
    });
  },[scroll,enabled,scope]);
  return enabled&&preview?.scope===scope?preview.keys:selection;
}
