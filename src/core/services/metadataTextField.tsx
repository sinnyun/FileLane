import { useId, useState, type ChangeEvent } from 'react';
import type { InspectorFieldSlot } from '@core/services/ui.service';

export function metadataTextField(
  key: string,
  label: string,
  choices: readonly string[],
  placeholder: string,
  hint?: (value: string) => string,
): InspectorFieldSlot['component'] {
  return function MetadataTextField({ item, commit }) {
    const listId = useId();
    const [draft, setDraft] = useState(() =>
      typeof item.metadata[key] === 'string' ? item.metadata[key] : '',
    );
    return (
      <label className="fl-inspector-field flex flex-col gap-1">
        <span className="fl-inspector-label text-[11px] text-muted-foreground">{label}</span>
        <input
          className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
          type="text"
          list={listId}
          title={hint?.(draft)}
          placeholder={placeholder}
          value={draft}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setDraft(e.target.value)}
          onBlur={() => commit(key, draft)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
        <datalist id={listId}>
          {choices.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      </label>
    );
  };
}
