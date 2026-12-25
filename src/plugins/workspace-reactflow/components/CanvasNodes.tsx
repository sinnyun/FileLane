import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { CanvasFlowNode } from '../types';
import {
  ArchiveNode,
  AudioPlayerCard,
  ColorSwatchCard,
  FileNode,
  FolderNode,
  ImageNode,
  NoteNode,
  SchemaNode,
  TrackNode,
  VersionStackCard,
} from './nodes';
import { isAudioItem, isColorSwatchItem, isVersionStackItem } from './nodes/helpers';

/**
 * React Flow `canvasItem` node dispatcher.
 *
 * Every specialized node (`ImageNode`, `FolderNode`, `NoteNode`,
 * `ArchiveNode`, `FileNode`, `SchemaNode`, `VersionStackCard`,
 * `ColorSwatchCard`, `AudioPlayerCard`) extends the unified
 * `BaseCanvasNode`, which centralizes styling, ports, layout, and
 * toolbar interactions.
 */
export const CanvasItemNode = memo(function CanvasItemNode({
  data,
  selected,
}: NodeProps<CanvasFlowNode>) {
  const {
    item,
    onExpandArchive,
    childCount,
    childPreviews,
    collapsedHiddenCount,
    collapsed,
    lineageRole,
    schema,
  } = data;

  if (schema) {
    return (
      <SchemaNode
        item={item}
        schema={schema}
        selected={Boolean(selected)}
        lineageRole={lineageRole}
      />
    );
  }

  if (isVersionStackItem(item)) {
    return <VersionStackCard item={item} selected={Boolean(selected)} lineageRole={lineageRole} />;
  }

  if (isColorSwatchItem(item)) {
    return <ColorSwatchCard item={item} selected={Boolean(selected)} lineageRole={lineageRole} />;
  }

  if (isAudioItem(item)) {
    return <AudioPlayerCard item={item} selected={Boolean(selected)} lineageRole={lineageRole} />;
  }

  if (item.metadata.swimlane === true) {
    return (
      <TrackNode
        item={item}
        selected={Boolean(selected)}
        lineageRole={lineageRole}
        childCount={childCount}
      />
    );
  }

  switch (item.kind) {
    case 'image':
      return <ImageNode item={item} selected={Boolean(selected)} lineageRole={lineageRole} />;
    case 'folder':
    case 'group':
      return (
        <FolderNode
          item={item}
          selected={Boolean(selected)}
          lineageRole={lineageRole}
          childCount={childCount}
          childPreviews={childPreviews}
          collapsed={collapsed === true}
          collapsedHiddenCount={collapsedHiddenCount}
        />
      );
    case 'note':
      return <NoteNode item={item} selected={Boolean(selected)} lineageRole={lineageRole} />;
    case 'archive':
      return (
        <ArchiveNode
          item={item}
          selected={Boolean(selected)}
          lineageRole={lineageRole}
          onExpandArchive={onExpandArchive}
        />
      );
    case 'file':
      return <FileNode item={item} selected={Boolean(selected)} lineageRole={lineageRole} />;
  }
});

export {
  ArchiveNode,
  AudioPlayerCard,
  BaseCanvasNode,
  ColorSwatchCard,
  FileNode,
  FolderNode,
  ImageNode,
  NodeKindIcon,
  NoteNode,
  SchemaNode,
  TrackNode,
  VersionStackCard,
} from './nodes';
export type {
  ArchiveNodeProps,
  AudioPlayerCardProps,
  BaseCanvasNodePortOverride,
  BaseCanvasNodeProps,
  ColorSwatchCardProps,
  FileNodeProps,
  FolderNodeProps,
  FolderViewMode,
  ImageNodeProps,
  NoteNodeProps,
  SchemaNodeProps,
  TrackNodeProps,
  VersionStackCardProps,
} from './nodes';
