import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { VirtualMasonryGrid } from '../VirtualMasonryGrid';

describe('VirtualMasonryGrid', () => {
  it('keeps DOM node count bounded even with 100,000 items', () => {
    const items = Array.from({ length: 100_000 }, (_, i) => ({
      id: `item-${i}`,
      ar: i % 3 === 0 ? 1.5 : i % 3 === 1 ? 0.75 : 1.0,
    }));

    const { container } = render(
      <div style={{ width: 960, height: 720 }}>
        <VirtualMasonryGrid
          items={items}
          mode="masonry"
          cardWidth={200}
          gap={10}
          overscanPx={300}
          getKey={(it) => it.id}
          getAspectRatio={(it) => it.ar}
          renderItem={(it) => <div data-testid="masonry-item">{it.id}</div>}
        />
      </div>,
    );

    const rendered = container.querySelectorAll('[data-testid="masonry-item"]');
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(150);
  });

  it('renders justified mode with bounded DOM nodes', () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
      id: `j-${i}`,
      ar: 0.6 + (i % 5) * 0.35,
    }));

    const { container } = render(
      <VirtualMasonryGrid
        items={items}
        mode="justified"
        targetRowHeight={160}
        gap={8}
        getKey={(it) => it.id}
        getAspectRatio={(it) => it.ar}
        renderItem={(it) => <div data-testid="justified-item">{it.id}</div>}
      />,
    );

    const rendered = container.querySelectorAll('[data-testid="justified-item"]');
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(150);
  });
});
