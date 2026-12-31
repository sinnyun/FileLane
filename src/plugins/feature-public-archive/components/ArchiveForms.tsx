import { useId, useState } from 'react';
import { SaveIcon, TrashIcon } from '@shared/icons';
import type { PublicArchiveService } from '../types';

export type ArchiveDraft = Parameters<PublicArchiveService['upsertEntry']>[0];

interface FormProps {
  service: PublicArchiveService;
  onCancel(): void;
  run(action: () => Promise<void>): void;
}

export function EntryForm({
  service,
  draft,
  onCancel,
  run,
  onSaved,
}: FormProps & {
  draft: ArchiveDraft;
  onSaved(): void;
}) {
  const { groups, tags } = service.getStore();
  const groupListId = useId();
  const [editor] = useState(() => ({
    storageDir: service.getStore().storageDir ?? null,
    original: draft.id ? service.getEntries().find((item) => item.id === draft.id) : undefined,
  }));
  const [title, setTitle] = useState(draft.title);
  const [category, setCategory] = useState(draft.category);
  const [tagText, setTagText] = useState(draft.tags.join('，'));
  const [note, setNote] = useState(draft.note ?? '');
  const [sourceUrl, setSourceUrl] = useState(draft.sourceUrl ?? '');
  const [colors, setColors] = useState(draft.paletteColors?.join(', ') ?? '');
  const isPalette = draft.kind === 'palette';
  const selectedTags = tagText
    .split(/[,，、]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const save = async () => {
    const paletteColors = colors.trim().split(/[\s,，]+/);
    if (isPalette && !paletteColors.every((c) => /^#[0-9a-f]{6}$/i.test(c))) {
      throw new Error('请输入六位色值，例如 #1d4ed8，多个颜色用逗号分隔');
    }
    await service.upsertEntry(
      {
        ...draft,
        title,
        category,
        tags: selectedTags,
        note: note.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        ...(isPalette ? { paletteColors } : {}),
      },
      editor,
    );
    onSaved();
  };

  return (
    <form
      className="fl-pa-form"
      onSubmit={(event) => {
        event.preventDefault();
        run(save);
      }}
    >
      <strong>{draft.id ? '编辑档案' : isPalette ? '新建配色方案' : '添加到资产库'}</strong>
      {draft.sourcePath && <code className="fl-pa-card-path">{draft.sourcePath}</code>}
      <label>
        {isPalette ? '配色方案名称' : '档案名称'}
        <input required value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      {isPalette && (
        <label>
          色值列表
          <input value={colors} onChange={(event) => setColors(event.target.value)} />
        </label>
      )}
      <label>
        分组
        <input
          list={groupListId}
          placeholder="选择或输入新分组"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        />
        <datalist id={groupListId}>
          {groups?.map((group) => (
            <option key={group} value={group} />
          ))}
        </datalist>
      </label>
      <label>
        标签
        <input
          placeholder="多个标签用逗号分隔"
          value={tagText}
          onChange={(event) => setTagText(event.target.value)}
        />
      </label>
      {!!tags?.length && (
        <div className="fl-pa-tags">
          {tags.map((tag) => (
            <button
              type="button"
              key={tag}
              aria-pressed={selectedTags.includes(tag)}
              onClick={() =>
                setTagText(
                  (selectedTags.includes(tag)
                    ? selectedTags.filter((t) => t !== tag)
                    : [...selectedTags, tag]
                  ).join('，'),
                )
              }
            >
              {tag}
            </button>
          ))}
        </div>
      )}
      <label>
        来源链接
        <input
          type="url"
          placeholder="https://..."
          value={sourceUrl}
          onChange={(event) => setSourceUrl(event.target.value)}
        />
      </label>
      <label>
        备注
        <input value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div className="fl-pa-card-actions">
        <button type="submit" className="primary" disabled={!title.trim()}>
          <SaveIcon size={14} />
          保存
        </button>
        <button type="button" onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}

export function LabelForm({ service, run, onCancel }: FormProps) {
  const [type, setType] = useState<'groups' | 'tags'>('groups');
  const [previous, setPrevious] = useState('');
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const label = type === 'groups' ? '分组' : '标签';
  const select = (value: string) => {
    setPrevious(value);
    setName(value);
    setDeleting(false);
  };
  const apply = (value: string) =>
    run(async () => {
      await service.changeLabel(type, previous, value);
      select('');
    });

  return (
    <form
      className="fl-pa-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!deleting) apply(name.trim());
      }}
    >
      <strong>管理分组和标签</strong>
      <div className="fl-pa-card-actions">
        <button
          type="button"
          aria-pressed={type === 'groups'}
          onClick={() => {
            setType('groups');
            select('');
          }}
        >
          分组
        </button>
        <button
          type="button"
          aria-pressed={type === 'tags'}
          onClick={() => {
            setType('tags');
            select('');
          }}
        >
          标签
        </button>
      </div>
      <select
        aria-label={`管理${label}`}
        value={previous}
        onChange={(event) => select(event.target.value)}
      >
        <option value="">新建{label}</option>
        {service.getStore()[type]?.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
      {deleting ? (
        <>
          <span>
            删除{label}「{previous}」会解除关联，保留全部档案。
          </span>
          <div className="fl-pa-card-actions">
            <button type="button" onClick={() => apply('')}>
              确认删除
            </button>
            <button type="button" onClick={() => setDeleting(false)}>
              取消
            </button>
          </div>
        </>
      ) : (
        <>
          <input
            aria-label={`${label}名称`}
            placeholder={`${label}名称`}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="fl-pa-card-actions">
            <button
              type="submit"
              className="primary"
              disabled={
                !name.trim() ||
                name.trim() === previous ||
                (type === 'tags' && /[,，、]/.test(name))
              }
            >
              {previous ? '重命名' : '新建'}
              {label}
            </button>
            {previous && (
              <button type="button" onClick={() => setDeleting(true)}>
                <TrashIcon size={13} />
                删除{label}
              </button>
            )}
            <button type="button" onClick={onCancel}>
              完成
            </button>
          </div>
        </>
      )}
    </form>
  );
}
