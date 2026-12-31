/**
 * Build the custom-protocol thumbnail URL served directly by the Tauri backend.
 * WebView2 on Windows maps custom schemes to `http://<scheme>.localhost/`,
 * while macOS/Linux WebViews use `<scheme>://localhost/`.
 */
export function buildAssetThumbUrl(
  vaultId: string,
  entryId: string,
  width = 320,
  rev = '',
): string {
  const isWindows =
    typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent ?? '');
  const origin = isWindows ? 'http://thumb.localhost' : 'thumb://localhost';
  const v = encodeURIComponent(rev || '0');
  const w = Math.max(32, Math.min(1024, Math.round(width)));
  return `${origin}/${encodeURIComponent(vaultId)}/${encodeURIComponent(entryId)}?w=${w}&v=${v}`;
}
