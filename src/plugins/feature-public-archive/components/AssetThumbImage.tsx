import { useState, type ReactNode } from 'react';

/** Shared asset detail fallback, including stale or invalid thumbnail caches. */
export function AssetThumbImage({ src, alt, className, fallback }: {
  src: string; alt: string; className?: string; fallback: ReactNode;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return failedUrl === src ? fallback : (
    <img src={src} alt={alt} className={className} draggable={false} onError={() => setFailedUrl(src)} />
  );
}
