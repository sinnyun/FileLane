import { XIcon } from '@shared/icons';

const PRESET_SWATCHES = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#111827',
  '#f8fafc',
];

export interface ColorFilterBarProps {
  colorHex: string;
  tolerance: number;
  onChange: (hex: string, tolerance: number) => void;
}

export function ColorFilterBar({ colorHex, tolerance, onChange }: ColorFilterBarProps) {
  return (
    <div className="fl-vault-color-bar">
      <div className="fl-vault-color-swatches">
        {PRESET_SWATCHES.map((hex) => (
          <button
            key={hex}
            type="button"
            className={`fl-vault-color-dot${colorHex.toLowerCase() === hex ? ' is-active' : ''}`}
            style={{ backgroundColor: hex }}
            aria-label={`按颜色 ${hex} 筛选`}
            title={`按颜色 ${hex} 筛选`}
            onClick={() => onChange(colorHex.toLowerCase() === hex ? '' : hex, tolerance)}
          />
        ))}
        <input
          type="color"
          aria-label="自定义筛选颜色"
          className="fl-vault-color-picker"
          value={colorHex || '#3b82f6'}
          onChange={(e) => onChange(e.target.value, tolerance)}
        />
        {colorHex && (
          <button
            type="button"
            className="fl-bw-btn fl-vault-color-clear"
            aria-label="清除颜色筛选"
            onClick={() => onChange('', tolerance)}
          >
            <XIcon size={12} />
          </button>
        )}
      </div>
      {colorHex && (
        <label className="fl-vault-color-tol">
          <span>容差</span>
          <input
            type="range"
            min={0.08}
            max={0.5}
            step={0.02}
            value={tolerance}
            onChange={(e) => onChange(colorHex, Number(e.target.value))}
          />
        </label>
      )}
    </div>
  );
}
