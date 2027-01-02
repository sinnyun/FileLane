import { useEffect, useRef, useState } from 'react';
import { ImageIcon, SearchIcon, XIcon } from '@shared/icons';
import { useExternalFileDrop } from '@core/file-tools/externalDrop';
import { encodeReferenceImage, encodeReferencePath } from '../logic/assetSearch';

/** The selected image stays in memory until the user explicitly starts a search. */
export function ReferenceImageSearch({
  onSearch,
  toAssetUrl,
  hasImageModel,
  onOpenAiSettings,
}: {
  onSearch: (base64: string) => void;
  toAssetUrl: (path: string) => string;
  hasImageModel?: boolean;
  onOpenAiSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [encoded, setEncoded] = useState<string | null>(null);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );

  const reset = () => {
    sequence.current++;
    setName('');
    setEncoded(null);
    setError('');
  };
  const select = async (file?: File) => {
    reset();
    if (!file) return;
    const current = sequence.current;
    setName(file.name);
    try {
      const result = await encodeReferenceImage(file);
      if (current === sequence.current) setEncoded(result);
    } catch (err) {
      if (current === sequence.current)
        setError(err instanceof Error ? err.message : '无法读取图片');
    }
  };
  useExternalFileDrop(
    open,
    (target) => target.kind === 'reference-image',
    (paths) => {
      reset();
      if (paths.length !== 1 || !paths[0]) {
        setError('请选择一张本地图片');
        return;
      }
      const current = sequence.current;
      const path = paths[0];
      setName(path.split(/[\\/]/).pop() ?? path);
      void encodeReferencePath(path, toAssetUrl)
        .then((result) => {
          if (current === sequence.current) setEncoded(result);
        })
        .catch((err: unknown) => {
          if (current === sequence.current)
            setError(err instanceof Error ? err.message : '无法读取图片');
        });
    },
  );

  return (
    <div
      className="fl-asset-reference"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          reset();
          setOpen(false);
          e.currentTarget.querySelector('button')?.focus();
        }
      }}
    >
      <button
        type="button"
        className="fl-bw-btn"
        aria-expanded={open}
        onClick={() => {
          if (open) reset();
          setOpen(!open);
        }}
      >
        <ImageIcon size={14} /> 以图搜索
      </button>
      {open && (
        <div
          className="fl-vault-banner fl-asset-reference-panel"
          role="region"
          aria-label="参考图片搜索"
          data-drop-reference-image=""
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void select(e.dataTransfer.files[0]);
          }}
        >
          <div>
            <label>
              选择或拖入参考图片
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  void select(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            {name && <span> {name}</span>}
            <p>
              拖入或选择一张参考图，按画面相似度查找库内素材；图片仅在点击搜索时交给已配置的模型处理，不会导入资产库。
            </p>
            {hasImageModel === false && (
              <p className="fl-asset-reference-hint">
                尚未配置「以图搜图」模型。
                {onOpenAiSettings && (
                  <button
                    type="button"
                    className="fl-bw-btn"
                    onClick={() => {
                      reset();
                      setOpen(false);
                      onOpenAiSettings();
                    }}
                  >
                    前往 AI 助手配置
                  </button>
                )}
              </p>
            )}
            {error && <span role="alert">{error}</span>}
          </div>
          <div className="fl-vault-banner-actions">
            <button
              type="button"
              className="fl-bw-btn"
              disabled={!encoded}
              onClick={() => {
                if (!encoded) return;
                onSearch(encoded);
                reset();
                setOpen(false);
              }}
            >
              <SearchIcon size={14} /> 搜索参考图片
            </button>
            <button
              type="button"
              className="fl-bw-btn"
              aria-label="关闭以图搜索"
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              <XIcon size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
