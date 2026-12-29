import { FolderIcon } from '@shared/icons';
import { normalizeMediaExtension } from '../logic/media-formats';

export function FolderGlyph({ size = 44 }: { size?: number }) {
  return (
    <FolderIcon size={size} />
  );
}

interface Props {
  isDir: boolean;
  name?: string;
  ext?: string;
  offline?: boolean;
  size?: number;
}

export function FileThumbFallback({ isDir, name, ext, offline, size }: Props) {
  if (isDir) return <FolderGlyph size={size} />;
  if (offline) return <span>已归档</span>;
  const label = ext || normalizeMediaExtension(name).slice(1);
  return <span>{label.toUpperCase() || 'FILE'}</span>;
}
