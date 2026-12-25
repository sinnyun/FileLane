import type { ComponentProps } from 'react';
import { Handle, type HandleProps } from '@xyflow/react';
import { cn } from './cn';

export type BaseHandleProps = HandleProps & Omit<ComponentProps<'div'>, 'id'>;

export function BaseHandle({ className, children, ...props }: BaseHandleProps) {
  return (
    <Handle
      {...props}
      className={cn(
        'h-[10px] w-[10px] rounded-full border border-border bg-secondary transition',
        className,
      )}
    >
      {children}
    </Handle>
  );
}
