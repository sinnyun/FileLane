import { useState } from 'react';
import type { PublicArchiveEntry } from '@shared/domain';
import type { AssetInspectorSectionContribution } from '@core/services/assetMedia.service';
import { FileTextIcon } from '@shared/icons';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function comments(entry: PublicArchiveEntry) {
  const data = record(record(entry.extensions?.eagle)?.metadata)?.comments;
  return Array.isArray(data) ? data : [];
}

function EagleComments({ entry }: {entry: PublicArchiveEntry}) {
  const [open, setOpen] = useState(false);
  const raw = comments(entry);
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><FileTextIcon size={14} /> Eagle 批注（{raw.length}）</summary>
    {open && <ol className="fl-vault-eagle-notes">
      {raw.map((item, index) => {
        const fields = record(item);
        const note = typeof item === 'string' ? item : fields?.annotation ?? fields?.text ?? fields?.comment;
        // A region/time annotation may have no text. Coordinates and unrecognized fields remain in extensions.eagle.
        return <li key={index}>{typeof note === 'string' && note.trim() ? note : '无文字批注'}</li>;
      })}
    </ol>}
  </details>;
}

export const eagleCommentsSection: AssetInspectorSectionContribution = {
  id: 'public-archive.eagle-comments',
  order: 45,
  match: entry => comments(entry).length > 0,
  component: ({entry}) => <EagleComments key={entry.id} entry={entry} />,
};
