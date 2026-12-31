import { ArchiveIcon, FolderIcon } from '@shared/icons';
import { normalizeMediaExtension } from '../logic/media-formats';

export function FolderGlyph({ size = 44 }: { size?: number }) {
  return (
    <FolderIcon size={size} />
  );
}

type FormatTone = 'psd' | 'cdr' | 'ai' | 'pdf' | 'img' | 'zip' | 'doc' | 'tdraw' | 'neutral';

export function getFormatTone(ext: string): FormatTone {
  const e = ext.toLowerCase();
  if (e === 'psd' || e === 'psb') return 'psd';
  if (e === 'cdr') return 'cdr';
  if (e === 'ai' || e === 'eps' || e === 'af' || e === 'afdesign' || e === 'afphoto') return 'ai';
  if (e === 'pdf') return 'pdf';
  if (e === 'tdraw') return 'tdraw';
  if (['tif', 'tiff', 'png', 'jpg', 'jpeg', 'webp', 'svg', 'bmp', 'gif'].includes(e)) return 'img';
  if (['zip', 'rar', '7z', 'zpaq', 'tar', 'gz'].includes(e)) return 'zip';
  if (['xlsx', 'xls', 'csv', 'docx', 'doc', 'pptx', 'ppt', 'md', 'txt'].includes(e)) return 'doc';
  return 'neutral';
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
  const raw = (ext || normalizeMediaExtension(name).slice(1)).toUpperCase();
  const label = raw || 'FILE';
  const tone = getFormatTone(label);
  return (
    <span
      className={`fl-fmt-fallback fl-fmt-fallback--${tone}`}
      data-offline={offline ? 'true' : undefined}
    >
      <span className="fl-fmt-ext">{label}</span>
      {offline ? (
        <span className="fl-fmt-offline-tag" title="仅在归档中" aria-label="仅在归档中">
          <ArchiveIcon size={11} />
        </span>
      ) : null}
    </span>
  );
}
