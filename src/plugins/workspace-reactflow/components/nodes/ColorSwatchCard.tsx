import { useState, type MouseEvent } from 'react';
import { CheckIcon, CopyIcon } from '@shared/icons';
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
      <div className="fl-rf-swatch-body">
        <div className="fl-rf-swatch-grid">
          {swatches.map((swatch, index) => (
            <button
              key={`${swatch.hex}-${index}`}
              type="button"
              className="fl-rf-swatch-cell"
              style={{ background: swatch.hex }}
              title={`点击复制 ${swatch.hex}${swatch.name ? ` · ${swatch.name}` : ''}`}
              aria-label={`复制颜色 ${swatch.hex}${swatch.name ? ` · ${swatch.name}` : ''}`}
              onClick={(event) => handleCopy(swatch.hex, event)}
            >
              <span className="fl-rf-swatch-hex" style={{display:'inline-flex',alignItems:'center',gap:2,maxWidth:'100%',minWidth:0}}>
                {copiedHex === swatch.hex ? <CheckIcon size={9} aria-hidden="true" style={{flexShrink:0}} /> : <CopyIcon size={9} aria-hidden="true" style={{flexShrink:0}} />}
                <span style={{minWidth:0,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
                  {copiedHex === swatch.hex ? '已复制' : swatch.hex.toUpperCase()}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </BaseCanvasNode>
  );
}
