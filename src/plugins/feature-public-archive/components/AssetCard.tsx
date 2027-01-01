import { formatFileSize } from '@core/file-browser';
import { memo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { PublicArchiveEntry } from '@shared/domain';
import type { AssetLayoutItem } from '@shared/protocol';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import { resolveMediaFormat } from '@core/file-browser';
import {
  ArchiveIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  ImageIcon,
  LayersIcon,
  MusicIcon,
  PauseIcon,
  PlayIcon,
  SparklesIcon,
  StarIcon,
  TriangleAlertIcon,
} from '@shared/icons';

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac']);

function renderCategoryIcon(ext: string, isDir: boolean, kind: string) {
  if (isDir) return <FolderIcon size={28} />;
  if (kind === 'palette') return <SparklesIcon size={28} />;
  const fmt = resolveMediaFormat(ext ? `file.${ext}` : '');
  switch (fmt?.category) {
    case 'image':
      return <ImageIcon size={28} />;
    case 'video':
      return <PlayIcon size={28} />;
    case 'audio':
      return <MusicIcon size={28} />;
    case 'design':
      return <LayersIcon size={28} />;
    case 'archive':
      return <ArchiveIcon size={28} />;
    case 'document':
    case 'code':
      return <FileTextIcon size={28} />;
    default:
      return <FileIcon size={28} />;
  }
}

export interface AssetCardProps {
  ctx: Context;
  vaultId: string | null;
  layoutItem: AssetLayoutItem;
  entry?: PublicArchiveEntry;
  selected: boolean;
  selectedIds?: ReadonlySet<string>;
  mediaHeight?: number;
  thumbWidth?: number;
  retryEpoch?: number;
  matchReasons?: readonly string[];
  onSelect: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

/**
 * Pure virtualized asset card.
 * Zero per-card IPC: only renders `thumb://` when `thumbState` is `ready`/`pending`,
 * or when an enabled extension supports its type. Otherwise `none`/`failed` falls back directly to Kubai icons.
 */
export const AssetCard = memo(function AssetCard({
  ctx,
  vaultId,
  layoutItem,
  entry,
  selected,
  selectedIds,
  mediaHeight,
  thumbWidth = 320,
  retryEpoch = 0,
  matchReasons,
  onSelect,
  onDoubleClick,
  onContextMenu,
}: AssetCardProps) {
  const [failedAttempt, setFailedAttempt] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const extLower = layoutItem.ext.toLowerCase();
  const isOnline = layoutItem.status === 'online';
  const canHoverVideo = hovered && ctx.bridge.isTauri() && isOnline && Boolean(entry?.sourcePath) && VIDEO_EXTS.has(extLower);
  const canHoverGif = hovered && ctx.bridge.isTauri() && isOnline && Boolean(entry?.sourcePath) && extLower === 'gif';
  const canHoverAudio = hovered && ctx.bridge.isTauri() && isOnline && Boolean(entry?.sourcePath) && AUDIO_EXTS.has(extLower);
  const mediaVersion = useSyncExternalStore(
    ctx.assetMedia.subscribe,
    ctx.assetMedia.getVersion,
  );
  const overlays = mediaVersion >= 0 ? ctx.assetMedia.getCardOverlays(layoutItem) : [];
  const cachedState = layoutItem.thumbState === 'ready' || layoutItem.thumbState === 'pending';
  const providerKey = layoutItem.status === 'online' || cachedState ? ctx.assetMedia.thumbnailProviderKey(layoutItem.ext) : '';
  const revision = providerKey ? layoutItem.rev + '|' + providerKey : layoutItem.rev;
  const thumbUrl = vaultId ? buildAssetThumbUrl(vaultId, layoutItem.id, thumbWidth, revision) : '';
  const attempt = `${retryEpoch}:${thumbUrl}`;

  const isPalette = layoutItem.kind === 'palette' && entry?.paletteColors?.length;
  const oldProvider = layoutItem.thumbProviderVer ?? entry?.fileMeta?.thumbProviderVer;
  const nativeThumb = !oldProvider?.startsWith('extension:') &&
    (layoutItem.thumbState === 'ready' || layoutItem.thumbState === 'pending');
  const canTryThumb =
    !isPalette &&
    !layoutItem.isDir &&
    Boolean(vaultId) &&
    (nativeThumb || Boolean(providerKey)) &&
    failedAttempt !== attempt;

  const title = entry?.title ?? (layoutItem.ext ? `${layoutItem.id}.${layoutItem.ext}` : layoutItem.id);
  const badgeText =
    layoutItem.kind === 'palette'
      ? '配色'
      : layoutItem.kind === 'template'
        ? layoutItem.ext === 'tdraw'
          ? 'TDRAW'
          : 'CDR'
        : layoutItem.ext.toUpperCase() || (layoutItem.isDir ? 'DIR' : 'FILE');

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => {
        const ids = selected && selectedIds?.size ? [...selectedIds] : [layoutItem.id];
        e.dataTransfer.setData('application/x-filelane-asset-ids', JSON.stringify(ids));
        e.dataTransfer.effectAllowed = 'copyMove';
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        if (audioRef.current) {
          audioRef.current.pause();
          setAudioPlaying(false);
        }
      }}
      onPointerMove={(e) => {
        if (!canHoverVideo || !videoRef.current || !videoRef.current.duration) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        videoRef.current.currentTime = ratio * videoRef.current.duration;
      }}
      title={matchReasons?.length ? `匹配依据：${matchReasons.join('、')}` : undefined}
      className={`fl-vault-card${selected ? ' is-selected' : ''}${layoutItem.status !== 'online' ? ' is-offline' : ''}`}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onDoubleClick();
        }
      }}
      data-entry-id={layoutItem.id}
      data-thumb-state={layoutItem.thumbState}
    >
      <div
        className="fl-vault-card-media"
        style={mediaHeight ? { height: `${mediaHeight}px` } : undefined}
      >
        {canHoverVideo ? (
          <video
            ref={videoRef}
            src={ctx.bridge.toAssetUrl(entry!.sourcePath!)}
            muted
            loop
            autoPlay
            playsInline
            className="fl-vault-card-video"
          />
        ) : isPalette ? (
          <div className="fl-vault-palette-preview">
            {entry!.paletteColors!.map((color, i) => (
              <span key={i} style={{ backgroundColor: color }} />
            ))}
          </div>
        ) : canHoverGif ? (
          <img src={ctx.bridge.toAssetUrl(entry!.sourcePath!)} alt={title} draggable={false} />
        ) : canTryThumb ? (
          <img
            src={thumbUrl}
            alt={title}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailedAttempt(attempt)}
          />
        ) : (
          <div className="fl-vault-icon-fallback">
            {renderCategoryIcon(layoutItem.ext, layoutItem.isDir, layoutItem.kind)}
            <span className="fl-vault-ext-badge">{badgeText}</span>
          </div>
        )}
        {canHoverAudio && (
          <>
            <audio ref={audioRef} src={ctx.bridge.toAssetUrl(entry!.sourcePath!)} preload="none" />
            <button
              type="button"
              className="fl-vault-audio-btn"
              aria-label={audioPlaying ? '暂停试听' : '试听音频'}
              onClick={(e) => {
                e.stopPropagation();
                if (!audioRef.current) return;
                if (audioPlaying) {
                  audioRef.current.pause();
                  setAudioPlaying(false);
                } else {
                  void audioRef.current.play();
                  setAudioPlaying(true);
                }
              }}
            >
              {audioPlaying ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
            </button>
          </>
        )}

        {/* Lightweight status badges */}
        {layoutItem.status !== 'online' && (
          <span
            className="fl-vault-status-badge"
            title={layoutItem.status === 'offline' ? '磁盘未挂载（离线浏览缓存）' : '源文件已移动或缺失'}
          >
            <TriangleAlertIcon size={12} />
            {layoutItem.status === 'offline' ? '离线' : '缺失'}
          </span>
        )}
        {layoutItem.storageMode === 'indexed' && layoutItem.status === 'online' && (
          <span className="fl-vault-mode-badge" title="索引式（原文件保留在原路径）">
            索引
          </span>
        )}

        {/* Plugin-registered card overlays (summary-only, zero per-card IPC) */}
        {overlays.length > 0 && (
          <div className="fl-vault-card-overlays">
            {overlays.map((ov) => (
              <div key={ov.id}>{ov.render(layoutItem)}</div>
            ))}
          </div>
        )}
      </div>

      <div className="fl-vault-card-footer">
        <span className="fl-vault-card-title" title={title}>
          {title}
        </span>
        <div className="fl-vault-card-sub">
          <span>{badgeText}</span>
          {entry?.fileMeta?.sizeBytes != null && (
            <span>{formatFileSize(entry.fileMeta.sizeBytes)}</span>
          )}
          {matchReasons?.length ? <small className="fl-vault-match" title={`匹配依据：${matchReasons.join('、')}`}>{matchReasons[0]}</small> : null}
          {entry?.rating ? (
            <span className="fl-vault-card-rating" aria-label={`评分 ${entry.rating}`}>
              <StarIcon size={10} />
              {entry.rating}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
});
