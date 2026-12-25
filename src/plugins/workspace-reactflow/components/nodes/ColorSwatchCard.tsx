import { useState, type MouseEvent } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { BaseCanvasNode } from './BaseCanvasNode';
import { parseSwatchColors } from './helpers';

export interface ColorSwatchCardProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/**
 * Lattice ColorSwatchCard extending BaseCanvasNode:
 * - 2×2 project color palette grid
 * - Displays HEX codes and copies to clipboard on click
 */
export function ColorSwatchCard({ item, selected, lineageRole }: ColorSwatchCardProps) {
  const swatches = parseSwatchColors(item).slice(0, 6);
  const [copiedHex, setCopiedHex] = useState<string | null>(null);

  const handleCopy = (hex: string, event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    setCopiedHex(hex);
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(hex).catch(() => {});
    }
    window.setTimeout(() => {
      setCopiedHex((prev) => (prev === hex ? null : prev));
    }, 1200);
  };

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
      showFormatBadge={false}
      className="fl-rf-node--swatch"
    >
      <div className="fl-rf-swatch-body nodrag nopan">
        <div className="fl-rf-swatch-grid">
          {swatches.map((swatch, index) => (
            <button
              key={`${swatch.hex}-${index}`}
              type="button"
              className="fl-rf-swatch-cell"
              style={{ background: swatch.hex }}
              title={`点击复制 ${swatch.hex}${swatch.name ? ` · ${swatch.name}` : ''}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => handleCopy(swatch.hex, event)}
            >
              <span className="fl-rf-swatch-hex">
                {copiedHex === swatch.hex ? '已复制' : swatch.hex.toUpperCase()}
              </span>
            </button>
          ))}
        </div>
      </div>
    </BaseCanvasNode>
  );
}
