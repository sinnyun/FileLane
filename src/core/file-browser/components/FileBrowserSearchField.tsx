import { SearchIcon } from '@shared/icons';
import type { Ref } from 'react';

/** UI only: the active workspace owns query state and search backend. */
export function FileBrowserSearchField({
  inputRef,
  query,
  onChange,
  placeholder,
  name = placeholder,
  testId,
  scopeLabel,
  inTitleBar = false,
  title,
}: {
  inputRef: Ref<HTMLInputElement>;
  query: string;
  onChange: (value: string) => void;
  placeholder: string;
  name?: string;
  testId?: string;
  scopeLabel?: string;
  inTitleBar?: boolean;
  title?: string;
}) {
  return (
    <label className={inTitleBar ? 'fl-fb-title-search' : 'fl-fb-search-field'} title={title}>
      <SearchIcon size={14} />
      <input
        ref={inputRef}
        type="search"
        className="fl-fb-search"
        data-testid={testId}
        aria-label={name}
        placeholder={placeholder}
        value={query}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && query) {
            e.preventDefault();
            e.stopPropagation();
            onChange('');
          }
        }}
      />
      {inTitleBar && scopeLabel && <small aria-hidden="true">{scopeLabel}</small>}
    </label>
  );
}
