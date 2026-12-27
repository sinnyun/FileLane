import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  isThumbEligibleExtension,
  mediaCategoryOf,
  normalizeMediaExtension,
} from './media-formats';
import { folder, leaf, total, type Project, type Entry } from './model';
type Snippet = { relPath: string; content: string };
const priority = (f: Entry) =>
  (f.relPath.includes('/') ? 100 : 0) +
  (/^(readme|说明)\.(md|txt)$/i.test(leaf(f.relPath))
    ? 1
    : /brief|简介|说明/i.test(leaf(f.relPath))
      ? 3
      : /package.json$/i.test(f.relPath)
        ? 4
        : /\.(md|txt)$/i.test(f.relPath)
          ? 10
          : 20);
export async function snippets(p: Project, kernel?: Context) {
  const list = p.files
    .filter(
      (f) => !f.offline && f.size > 0 && /\.(md|mdx|txt|rst|json|yaml|yml|toml)$/i.test(f.relPath),
    )
    .sort((a, b) => priority(a) - priority(b));
  let remaining = 2000;
  const result: Snippet[] = [];
  for (const f of list) {
    if (result.length === 2 || remaining <= 0) break;
    const text = f.blob
      ? await f.blob.slice(0, 8192).text()
      : kernel
        ? ((await kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
            action: 'snippet',
            path: p.path,
            rel: f.relPath,
          })) as string)
        : '';
    if (!text.trim() || text.includes('\0')) continue;
    const content = text.trim().slice(0, remaining);
    result.push({ relPath: f.relPath, content });
    remaining -= content.length;
  }
  return result;
}
export function sample(p: Project, textSnippets: Snippet[] = []) {
  const extensions = new Map<string, number>(),
    categories = new Map<string, number>(),
    folders = new Map<string, string[]>();
  for (const f of p.files) {
    const ext = normalizeMediaExtension(f.relPath) || '(无后缀)',
      category = mediaCategoryOf(f.relPath),
      dir = folder(f.relPath);
    extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
    categories.set(category, (categories.get(category) ?? 0) + 1);
    if (!folders.has(dir)) folders.set(dir, []);
    folders.get(dir)!.push(leaf(f.relPath));
  }
  const treeLines: string[] = [];
  for (const [name, list] of folders) {
    if (name.split('/').length > 3) continue;
    treeLines.push(name + ' (' + list.length + ')', ...list.slice(0, 8).map((f) => '  - ' + f));
    if (treeLines.length >= 80) break;
  }
  const coverRank = (f: Entry) =>
    (/cover|hero|thumb|preview|封面|主视觉/i.test(f.relPath) ? 0 : 10) +
    (mediaCategoryOf(f.relPath) === 'image' ? 0 : 2);
  const coverCandidates = p.files
    .filter((f) => f.thumbSupported ?? isThumbEligibleExtension(f.relPath))
    .sort((a, b) => coverRank(a) - coverRank(b))
    .slice(0, 15)
    .map((f) => f.relPath);
  return JSON.stringify(
    {
      projectName: p.name,
      fileCount: p.files.length,
      totalBytes: total(p.files),
      folderCount: folders.size,
      categories: Object.fromEntries(categories),
      topExtensions: [...extensions].sort((a, b) => b[1] - a[1]).slice(0, 12),
      treeLines: treeLines.slice(0, 80),
      textSnippets,
      coverCandidates,
    },
    null,
    2,
  );
}
