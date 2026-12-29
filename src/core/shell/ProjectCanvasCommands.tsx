import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// A scoped destination: inactive views and other workspaces never share commands.
// undefined is the standalone workspace; null is the shell awaiting its callback ref.
export const ProjectCanvasCommandTarget = createContext<HTMLElement | null | undefined>(undefined);

export const ProjectCanvasCommandMount = createContext<((element: HTMLDivElement | null) => void) | null>(null);

export function ProjectCanvasCommandHost() {
  const mount = useContext(ProjectCanvasCommandMount);
  return mount && <div className="fl-project-canvas-command-host" ref={mount} data-testid="project-canvas-command-host" />;
}

export function ProjectCanvasCommands({ children }: { children: ReactNode }) {
  const target = useContext(ProjectCanvasCommandTarget);
  const controls = <div className="fl-project-canvas-commands" role="group" aria-label="画布工具">{children}</div>;
  if (target === undefined) return controls;
  return target ? createPortal(controls, target) : null;
}
