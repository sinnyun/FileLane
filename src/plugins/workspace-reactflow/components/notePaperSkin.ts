type Ink = { canvas: string; edge: string; muted: string };

function safe(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** A shared decorative paper skin, not a screenshot, data image of a user's
 * file, duplicate canvas or hit layer. Text remains the real node's CSS text. */
export function notePaperSkin(colors: Ink, ruled: boolean): string {
  const fold =
    '<path d="M184 0h16v16z" fill="' +
    safe(colors.canvas) +
    '"/><path d="m184 0 16 16" fill="none" stroke="' +
    safe(colors.edge) +
    '"/>';
  const lines = ruled
    ? '<g fill="' +
      safe(colors.muted) +
      '" fill-opacity=".18"><rect x="16" y="43" width="154" height="6" rx="3"/><rect x="16" y="56" width="131" height="6" rx="3"/><rect x="16" y="69" width="97" height="6" rx="3"/></g>'
    : '';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" preserveAspectRatio="none">' +
    fold +
    lines +
    '</svg>';
  return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
}
export function watchNotePaperSkin(root: HTMLElement): () => void {
  const probe = document.createElement('i');
  probe.setAttribute('aria-hidden', 'true');
  Object.assign(probe.style, {
    position: 'absolute',
    width: '0',
    height: '0',
    visibility: 'hidden',
    pointerEvents: 'none',
  });
  root.append(probe);
  let frame = 0,
    last = '';
  function ink(token: string) {
    probe.style.color = token;
    return getComputedStyle(probe).color;
  }
  function update() {
    frame = 0;
    const colors = {
      canvas: ink('var(--fl-canvas-bg,var(--background,#faf8ff))'),
      edge: ink('var(--border,#cbd5e1)'),
      muted: ink('var(--muted-foreground,#94a3b8)'),
    };
    const key = colors.canvas + '|' + colors.edge + '|' + colors.muted;
    if (key === last) return;
    last = key;
    root.style.setProperty('--fl-note-skin-blank', notePaperSkin(colors, true));
    root.style.setProperty('--fl-note-skin-written', notePaperSkin(colors, false));
    root.setAttribute('data-note-paper-skin', '');
  }
  const queue = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  const observer = new MutationObserver(queue);
  for (let ancestor = root.parentElement; ancestor; ancestor = ancestor.parentElement)
    observer.observe(ancestor, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', queue);
  update();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    media?.removeEventListener?.('change', queue);
    root.removeAttribute('data-note-paper-skin');
    root.style.removeProperty('--fl-note-skin-blank');
    root.style.removeProperty('--fl-note-skin-written');
    probe.remove();
  };
}
