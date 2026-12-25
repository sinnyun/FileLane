import type { CSSProperties } from 'react';
import type { PortDescriptor } from '../types';

export interface PortBadgeProps {
  descriptor: PortDescriptor;
}

const badgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '2px 8px',
  borderRadius: 999,
  border: '1px solid rgba(148, 163, 184, 0.35)',
  background: 'rgba(15, 23, 42, 0.85)',
  color: '#e2e8f0',
  fontSize: 11,
};

const dotStyle: CSSProperties = {
  width: 8,
  height: 8,
  borderRadius: 999,
};

/** Small typed-port badge (label + color) for node cards and legends. */
export function PortBadge({ descriptor }: PortBadgeProps) {
  return (
    <span style={badgeStyle} data-port-kind={descriptor.kind} data-testid="flow-assist-port-badge">
      <span style={{ ...dotStyle, backgroundColor: descriptor.color }} />
      <span>{descriptor.label}</span>
    </span>
  );
}
