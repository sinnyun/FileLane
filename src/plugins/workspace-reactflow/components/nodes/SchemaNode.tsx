import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { Position } from '@xyflow/react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import type { SchemaCardLayout } from '../../logic/schemaCards';
import {
  DatabaseSchemaNode,
  DatabaseSchemaNodeBody,
  DatabaseSchemaNodeHeader,
  DatabaseSchemaTableCell,
  DatabaseSchemaTableRow,
} from '../rf-ui/database-schema-node';
import { LabeledHandle } from '../rf-ui/labeled-handle';
import { BaseCanvasNode } from './BaseCanvasNode';

export interface SchemaNodeProps {
  item: CanvasItem;
  schema: SchemaCardLayout;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/**
 * Structured schema card node extending BaseCanvasNode with header-aligned
 * default ports and labeled per-row field handles.
 */
export function SchemaNode({ item, schema, selected = false, lineageRole }: SchemaNodeProps) {
  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      showFormatBadge={false}
      className="fl-rf-node--schema"
      inputPort={
        schema.defaultInput
          ? { color: schema.defaultInput.color, top: schema.defaultInput.top }
          : undefined
      }
      outputPort={
        schema.defaultOutput
          ? { color: schema.defaultOutput.color, top: schema.defaultOutput.top }
          : undefined
      }
    >
      <DatabaseSchemaNode
        selected={selected}
        className="fl-rf-schema border-0 bg-transparent shadow-none"
        data-schema-card="true"
      >
        <DatabaseSchemaNodeHeader
          className="fl-rf-schema-header"
          style={{ height: schema.headerHeight }}
        >
          <span className="fl-rf-kind-pill fl-rf-kind-pill--schema">{schema.kindLabel}</span>
          <MiddleEllipsis className="fl-rf-schema-title" text={schema.title}/>
        </DatabaseSchemaNodeHeader>
        <DatabaseSchemaNodeBody className="fl-rf-schema-rows">
          {schema.rows.map((row) => {
            const targetPort = row.ports.find((port) => port.kind === 'target');
            const sourcePort = row.ports.find((port) => port.kind === 'source');
            return (
              <DatabaseSchemaTableRow
                key={row.id}
                className="fl-rf-schema-row"
                style={{ height: row.height }}
                data-schema-row={row.id}
              >
                <DatabaseSchemaTableCell className="pr-1">
                  {targetPort ? (
                    <LabeledHandle
                      id={targetPort.id}
                      type="target"
                      position={Position.Left}
                      title={row.label}
                      handleTitle={`${targetPort.label} (${targetPort.dataType})`}
                      className="-ml-1"
                      handleClassName="fl-rf-handle fl-rf-handle--schema fl-rf-handle--in !h-2 !w-2"
                      labelClassName="fl-rf-schema-row-label pl-1.5 pr-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                      handleStyle={{ background: targetPort.color, borderColor: 'var(--card)' }}
                      handleDataPort={targetPort.id}
                      handleDataPortColor={targetPort.color}
                      handleDataPortType={targetPort.dataType}
                    />
                  ) : (
                    <span
                      className="fl-rf-schema-row-label inline-block pl-2.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                      title={row.label}
                    >
                      {row.label}
                    </span>
                  )}
                </DatabaseSchemaTableCell>
                <DatabaseSchemaTableCell className="text-right">
                  {sourcePort ? (
                    <LabeledHandle
                      id={sourcePort.id}
                      type="source"
                      position={Position.Right}
                      title={row.value}
                      handleTitle={`${sourcePort.label} (${sourcePort.dataType})`}
                      className="-mr-1 justify-end"
                      handleClassName="fl-rf-handle fl-rf-handle--schema fl-rf-handle--out !h-2 !w-2"
                      labelClassName="fl-rf-schema-row-value max-w-[110px] truncate pl-1 pr-1.5 text-[10px] text-foreground"
                      handleStyle={{ background: sourcePort.color, borderColor: 'var(--card)' }}
                      handleDataPort={sourcePort.id}
                      handleDataPortColor={sourcePort.color}
                      handleDataPortType={sourcePort.dataType}
                    />
                  ) : (
                    <span
                      className="fl-rf-schema-row-value inline-block max-w-[120px] truncate pr-2.5 text-[10px] text-foreground"
                      title={row.value}
                    >
                      {row.value}
                    </span>
                  )}
                </DatabaseSchemaTableCell>
              </DatabaseSchemaTableRow>
            );
          })}
        </DatabaseSchemaNodeBody>
      </DatabaseSchemaNode>
    </BaseCanvasNode>
  );
}
