/** The registered canvas command owns Escape when an open disclosure loses
 * keyboard focus to the canvas body. No per-node global key listeners. */
let active: HTMLDetailsElement | null = null;

export function trackFolderDisplayDisclosure(disclosure: HTMLDetailsElement): () => void {
  active = disclosure;
  return () => {
    if (active === disclosure) active = null;
  };
}

export function closeFolderDisplayDisclosure(disclosure: HTMLDetailsElement): void {
  disclosure.open = false;
  disclosure.querySelector('summary')?.focus({ preventScroll: true });
}

export function hasOpenFolderDisplay(): boolean {
  return Boolean(active?.isConnected && active.open);
}

export function closeOpenFolderDisplay(): void {
  if (active?.isConnected && active.open) closeFolderDisplayDisclosure(active);
}
