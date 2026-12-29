import { defaultNormalizePath } from '../../file-browser';
import type { FileBrowserItem } from '../../file-browser';

/** Never interpret an ordinary file as a directory or choose silently among many selections. */
export function resolveBrowserReferencePath(currentPath:string,selected:readonly Pick<FileBrowserItem,'path'|'isDir'>[]):string|null {
  if(!currentPath||selected.length>1)return null;
  const entry=selected[0];
  if(!entry?.isDir)return currentPath;
  const here=defaultNormalizePath(currentPath).replace(/\/+$/,''),pick=defaultNormalizePath(entry.path).replace(/\/+$/,'');
  // Directory groups may expose deeper children. A stale selection from a different
  // directory must not override the current address.
  return pick===here||pick.startsWith(here+'/')?entry.path:currentPath;
}

