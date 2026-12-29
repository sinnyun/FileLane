import { normalizeMediaExtension } from '../logic/media-formats';

export function FolderGlyph({ size = 44 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={Math.round(size * 0.78)}
      viewBox="0 0 66 52"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 10Q3 4 9 4H25L32 11H56Q62 11 62 17V42Q62 48 56 48H9Q3 48 3 42Z"
        fill="var(--fl-accent)"
        opacity=".4"
      />
      <rect x="8" y="15" width="48" height="22" rx="3" fill="var(--fl-text)" opacity=".6" />
      <path
        d="M3 21Q3 18 7 18H60Q64 18 63 23L60 43Q59 48 54 48H9Q4 48 4 43Z"
        fill="var(--fl-accent)"
      />
    </svg>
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
