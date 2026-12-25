import type { ComponentProps, ReactNode } from 'react';
import { BaseNode } from './base-node';
import { cn } from './cn';

export interface DatabaseSchemaNodeProps extends ComponentProps<'div'> {
  className?: string;
  selected?: boolean;
  children?: ReactNode;
}

export function DatabaseSchemaNode({
  className,
  selected,
  children,
  ...props
}: DatabaseSchemaNodeProps) {
  return (
    <BaseNode
      className={cn(
        'flex h-full w-full flex-col overflow-visible rounded-md border border-border bg-card p-0 text-card-foreground',
        selected ? 'border-primary ring-2 ring-primary/35' : '',
        className,
      )}
      {...props}
    >
      {children}
    </BaseNode>
  );
}

export interface DatabaseSchemaNodeHeaderProps extends ComponentProps<'div'> {
  children?: ReactNode;
}

export function DatabaseSchemaNodeHeader({
  className,
  children,
  ...props
}: DatabaseSchemaNodeHeaderProps) {
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 rounded-t-md border-b border-border bg-secondary/80 px-2.5 text-xs font-semibold text-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export interface DatabaseSchemaNodeBodyProps extends ComponentProps<'table'> {
  children?: ReactNode;
}

export function DatabaseSchemaNodeBody({
  className,
  children,
  ...props
}: DatabaseSchemaNodeBodyProps) {
  return (
    <table
      className={cn('w-full border-collapse text-left text-[10px]', className)}
      {...props}
    >
      <tbody className="divide-y divide-border/60">{children}</tbody>
    </table>
  );
}

export interface DatabaseSchemaTableRowProps extends ComponentProps<'tr'> {
  children?: ReactNode;
}

export function DatabaseSchemaTableRow({
  className,
  children,
  ...props
}: DatabaseSchemaTableRowProps) {
  return (
    <tr className={cn('relative transition-colors hover:bg-accent/35', className)} {...props}>
      {children}
    </tr>
  );
}

export interface DatabaseSchemaTableCellProps extends ComponentProps<'td'> {
  children?: ReactNode;
}

export function DatabaseSchemaTableCell({
  className,
  children,
  ...props
}: DatabaseSchemaTableCellProps) {
  return (
    <td className={cn('p-0 align-middle', className)} {...props}>
      {children}
    </td>
  );
}
