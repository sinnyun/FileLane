import { FloatingPanel, type FloatingPanelProps } from '@core/floating-panel';

/** Share the existing tool content between its workspace and floating presentation. */
export function StudioPanel({ embedded, ...props }: FloatingPanelProps & { embedded?: boolean }) {
  if (!embedded) return <FloatingPanel {...props} />;
  return (
    <section className="fl-studio-panel" aria-label={props.ariaLabel}>
      <header className="fl-studio-panel-header">{props.header}</header>
      {props.children}
    </section>
  );
}
