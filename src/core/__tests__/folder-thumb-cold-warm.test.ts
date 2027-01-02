// @vitest-environment node
import { mkdtemp, mkdir, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { clearFolderPreviewCache, loadFolderPreviewEntries } from '../file-browser/logic/folderThumbPreview';

it('times cold vs warm representative-file discovery on the same 32 isolated directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'filelane-collage-timing-'));
  const dirs: string[] = [], files: string[] = [];
  let reads = 0;
  const list = async (dir:string) => {
    reads++;
    const entries: IndexedEntrySummary[] = await Promise.all((await readdir(dir)).map(async name => {
      const path = join(dir,name), info = await stat(path);
      return {path,id:path,name,mtimeMs:info.mtimeMs,size:info.size,kind:'image',mimeType:'image/png'} satisfies IndexedEntrySummary;
    }));
    return {entries,totalCount:entries.length};
  };
  try {
    for (let i=0; i<32; i++) {
      const dir=join(root,String(i)); await mkdir(dir); dirs.push(dir);
      for (let j=0; j<4; j++) {
        const path=join(dir,String(j)+'.png'); await writeFile(path,'fixture'); files.push(path);
      }
    }
    const pass = async () => {
      const times:number[] = [];
      for (const dir of dirs) {
        const start=performance.now(); const results=await loadFolderPreviewEntries(dir,list);
        times.push(performance.now()-start); expect(results).toHaveLength(4);
      }
      times.sort((a,b)=>a-b);
      return {p50Ms:+((times[15]!+times[16]!)/2).toFixed(4),p95Ms:+times[30]!.toFixed(4)};
    };
    const cold=await pass(); expect(reads).toBe(32);
    const warm=await pass(); expect(reads).toBe(32);
    console.info('[A4 folder discovery]', JSON.stringify({n:32,itemsPerFolder:4,cold,warm,coldReads:32,warmReads:0}));
  } finally {
    clearFolderPreviewCache();
    // Only paths successfully created by this fixture are touched, never recursive.
    for (const file of files) await unlink(file);
    for (const dir of dirs) await rmdir(dir);
    await rmdir(root);
  }
}, 30_000);
