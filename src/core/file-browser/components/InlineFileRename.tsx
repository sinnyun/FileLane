import { useLayoutEffect, useRef } from 'react';
import { selectExtension } from '../../services/filePreferences';
import { getFileStem } from '../logic/format';

interface Props {
  name: string;
  isDir: boolean;
  onCancel(): void;
  onCommit(name: string): Promise<void> | void;
  onStep?(backward: boolean): void;
}

/** Mount once per editing session; directory watches must never reselect the stem mid-typing. */
export function InlineFileRename({ name, isDir, onCancel, onCommit, onStep }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const initial = useRef({ name, isDir });
  const finished = useRef(false);
  const composing = useRef(false);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    const original = initial.current;
    el.focus({ preventScroll: true });
    const selection = selectExtension.value ? original.name : getFileStem(original.name, original.isDir);
    el.setSelectionRange(0, selection.length);
  }, []);

  function cancel() {
    if (finished.current) return;
    finished.current = true;
    onCancel();
  }
  async function finish(backward?: boolean) {
    if (finished.current) return;
    finished.current = true;
    const value = input.current?.value.trim() ?? '';
    onCancel(); // release the editor before file changes or a second blur can arrive
    if (value && value !== initial.current.name) await onCommit(value);
    if (backward !== undefined) onStep?.(backward);
  }

  return <input ref={input} type="text" className="fl-fb-rename-input" aria-label="重命名"
    defaultValue={initial.current.name}
    onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; }}
    onBlur={() => { if (composing.current) cancel(); else void finish(); }}
    onKeyDown={e => {
      e.stopPropagation();
      // WebView2 can send keyCode 229 around compositionend on Windows.
      if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); void finish(); }
      else if (e.key === 'Tab' && onStep) { e.preventDefault(); void finish(e.shiftKey); }
    }} />;
}
