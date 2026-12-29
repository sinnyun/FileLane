import { useMemo } from 'react';
import type { Context } from 'cordis';
import { FileBrowserThumb, type FileBrowserItem } from '@core/file-browser';
import { thumbnailPaths } from '../logic/archive';
import { join, type Project } from '../logic/model';
import './project-list.css';

export function projectCoverUrls(project: Project, bridge: Context['bridge']): string[] {
  const cover = project.files.find(file => file.relPath === project.cover);
  return thumbnailPaths(
    project.path,
    cover,
    project.cover === project.originalCover ? project.coverFile : undefined,
  ).map(rel => bridge.toAssetUrl(join(project.path, rel)));
}

export function ProjectListCover({ ctx, project }: { ctx: Context; project: Project }) {
  const item = useMemo((): FileBrowserItem | undefined => {
    const cachedThumbUrls = projectCoverUrls(project, ctx.bridge);
    // Reuse project-card resources only. Missing covers must not cause a directory scan
    // or new thumbnail batch for every row in a large library.
    if (cachedThumbUrls.length === 0) return undefined;
    return {
      id: project.path, name: project.name, path: project.path,
      isDir: true, size: 0, mtimeMs: project.scanned, category: 'folder', ext: '',
      cachedThumbUrls,
    };
  }, [ctx.bridge, project]);
  return <FileBrowserThumb className="lib-project-cover" ctx={ctx} bridge={ctx.bridge} item={item} compact />;
}
