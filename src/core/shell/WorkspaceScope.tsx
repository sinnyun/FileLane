import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { FrontendKernel } from '../kernel/kernel';
import type { WorkspaceContribution } from '../services/ui.service';
import type { WorkspaceId } from '../services/workspaceIds';
import { ToastHost } from './ToastHost';
import { CommandMenu } from './WorkspaceControls';

const Scope = createContext<{ kernel: FrontendKernel; workspace: WorkspaceId } | null>(null);

export function useActiveWorkspaceKernel() {
  return useContext(Scope)?.kernel;
}

export function useActiveWorkspaceId() {
  return useContext(Scope)?.workspace;
}

export function WorkspaceScope({
  kernel,
  workspace,
  active,
  children,
}: {
  kernel: FrontendKernel;
  workspace: WorkspaceId;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <Scope.Provider value={active ? { kernel, workspace } : null}>
      <div hidden={!active} data-workspace={workspace} style={{ minHeight: 0, height: '100%' }}>
        {children}
      </div>
    </Scope.Provider>
  );
}

// Embedded browser frames must not repeat the surrounding project's contributions.
export function EmbeddedWorkspace({ children }: { children: ReactNode }) {
  return <Scope.Provider value={null}>{children}</Scope.Provider>;
}

export function WorkspaceOutlet({ region, getSelectedPaths }: { region: Exclude<WorkspaceContribution['region'], 'studio-tab'>; getSelectedPaths?: () => string[] }) {
  const scope = useContext(Scope);
  return scope && <Contributions {...scope} region={region} getSelectedPaths={getSelectedPaths} />;
}

function Contributions({
  kernel,
  workspace,
  region,
  getSelectedPaths,
}: {
  kernel: FrontendKernel;
  workspace: WorkspaceId;
  region: WorkspaceContribution['region'];
  getSelectedPaths?: () => string[];
}) {
  const slots = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot().workspaceContributions,
  );
  const matching = slots.filter(
    (slot) => slot.region === region && (!slot.workspaces || slot.workspaces.includes(workspace)),
  );
  if (region !== 'toolbar') {
    return matching.map(({ id, component: Component }) => (
      <Component key={id} ctx={kernel.ctx} workspace={workspace} />
    ));
  }
  const groups = new Map<string, WorkspaceContribution[]>();
  for (const slot of matching) {
    if (!slot.group) continue;
    const list = groups.get(slot.group) ?? [];
    list.push(slot);
    groups.set(slot.group, list);
  }
  return matching.map((slot) => {
    const Component = slot.component;
    if (!slot.group) {
      return <Component key={slot.id} ctx={kernel.ctx} workspace={workspace} getSelectedPaths={getSelectedPaths} />;
    }
    const entries = groups.get(slot.group)!;
    if (entries.length === 1) {
      return <Component key={slot.id} ctx={kernel.ctx} workspace={workspace} />;
    }
    if (slot !== entries[0]) return null;
    return (
      <CommandMenu key={`group:${slot.group}`} label={slot.group} icon={slot.groupIcon ? <slot.groupIcon size={14} /> : slot.icon ? <slot.icon size={14} /> : undefined} align="end">
        {entries.map(({ id, component: Entry }) => (
          <Entry key={id} ctx={kernel.ctx} workspace={workspace} getSelectedPaths={getSelectedPaths} />
        ))}
      </CommandMenu>
    );
  });
}

export function GlobalLayers({ kernel }: { kernel: FrontendKernel }) {
  const modals = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot().omniModals,
  );
  return (
    <>
      {modals.map(({ id, component: Modal }) => (
        <Modal key={id} ctx={kernel.ctx} />
      ))}
      <ToastHost kernel={kernel} />
    </>
  );
}
