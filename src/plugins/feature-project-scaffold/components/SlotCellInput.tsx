import { CircleIcon, ImageIcon } from '@shared/icons';
import type { PublicArchiveEntry, TemplateSlotDescriptor } from '@shared/domain';

export function SlotCellInput({
  slot,
  value,
  assets,
  palettes,
  onChange,
}: {
  slot: TemplateSlotDescriptor;
  value: string | number | boolean | undefined;
  assets: readonly PublicArchiveEntry[];
  palettes: readonly PublicArchiveEntry[];
  onChange: (next: string | number | boolean) => void;
}) {
  if (slot.kind === 'toggle') {
    return (
      <input
        type="checkbox"
        aria-label={slot.label}
        checked={value === true || value === 'true'}
        onChange={(e) => onChange(e.target.checked)}
      />
    );
  }
  if (slot.kind === 'image') {
    return (
      <div className="fl-sc-cell-stack">
        <ImageIcon size={14} aria-hidden="true" />
        <select
          aria-label={`${slot.label} 素材选择`}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">选择公共档案素材…</option>
          {assets.map((asset) => (
            <option key={asset.id} value={asset.sourcePath ?? ''}>
              {asset.title}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (slot.kind === 'color' || slot.kind === 'stroke') {
    const paletteOptions = palettes.flatMap((p) =>
      (p.paletteColors ?? []).map((c) => ({ label: `${p.title} · ${c}`, color: c })),
    );
    return (
      <div className="fl-sc-color-cell">
        <input
          type="color"
          aria-label={`${slot.label} 色值`}
          value={typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#1d4ed8'}
          onChange={(e) => onChange(e.target.value)}
        />
        {paletteOptions.length > 0 && (<>
          <CircleIcon size={14} aria-hidden="true" />
          <select
            aria-label={`${slot.label} 配色预设`}
            value=""
            onChange={(e) => {
              if (e.target.value) onChange(e.target.value);
            }}
          >
            <option value="">色板</option>
            {paletteOptions.map((opt, idx) => (
              <option key={`${opt.color}-${idx}`} value={opt.color}>
                {opt.label}
              </option>
            ))}
          </select>
        </>)}
      </div>
    );
  }
  return (
    <input
      type="text"
      aria-label={slot.label}
      placeholder={slot.defaultValue || slot.label}
      value={value == null ? '' : String(value)}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

