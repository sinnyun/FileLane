import { Service, type Context } from 'cordis';
import { isPanelRect, type PanelRect } from './geometry';

export const panelStorageKey = (id: string) => 'filelane.floatingPanel.' + id + '.v1';

/** Host-lifetime UI geometry/stacking only. No project writes and no business panel content. */
export class FloatingPanelService extends Service {
  private readonly preferred = new Map<string, PanelRect | null>();
  private readonly openIds: string[] = [];
  private readonly listeners = new Set<() => void>();
  private revision = 0;

  constructor(ctx: Context) {
    super(ctx, 'floatingPanels', true);
  }

  load(id: string): PanelRect | null {
    if (!this.preferred.has(id)) {
      let saved: PanelRect | null = null;
      try {
        const raw = localStorage.getItem(panelStorageKey(id));
        if (raw) {
          const candidate: unknown = JSON.parse(raw);
          if (isPanelRect(candidate)) saved={ x:candidate.x,y:candidate.y,width:candidate.width,height:candidate.height };
        }
      } catch { /* Storage unavailable or from an older version; center instead. */ }
      this.preferred.set(id,saved);
    }
    const value=this.preferred.get(id);
    return value ? {...value} : null;
  }

  commit(id: string, rect: PanelRect) {
    if (!isPanelRect(rect)) return;
    const copy={...rect};
    this.preferred.set(id, copy);
    try {localStorage.setItem(panelStorageKey(id),JSON.stringify(copy));} catch { /* Session remains usable. */ }
  }

  reset(id: string) {
    this.preferred.delete(id);
    try {localStorage.removeItem(panelStorageKey(id));} catch { /* Session remains usable. */ }
  }

  register(id: string): () => void {
    this.raise(id);
    return () => {
      const index=this.openIds.indexOf(id);
      if(index !== -1){this.openIds.splice(index,1);this.notify();}
    };
  }

  raise(id:string) {
    const index=this.openIds.indexOf(id);
    if(index === this.openIds.length-1 && index!==-1) return;
    if(index!==-1) this.openIds.splice(index,1);
    this.openIds.push(id);this.notify();
  }

  layer(id:string){return 800+Math.max(0,this.openIds.indexOf(id));}
  isTop(id:string){return this.openIds.at(-1) === id;}
  getSnapshot(){return this.revision;}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
  private notify(){this.revision++;this.listeners.forEach(listener=>listener());}
}
