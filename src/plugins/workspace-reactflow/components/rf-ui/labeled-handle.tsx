import type { ComponentProps, CSSProperties } from 'react';
import type { HandleProps } from '@xyflow/react';
import { BaseHandle } from './base-handle';
import { cn } from './cn';

const flexDirections = {
  top: 'flex-col',
  right: 'flex-row-reverse justify-end',
  bottom: 'flex-col-reverse justify-end',
  left: 'flex-row',
};

export interface LabeledHandleProps extends HandleProps, Omit<ComponentProps<'div'>, 'id' | 'style'> {
  title: string;
  handleClassName?: string;
  labelClassName?: string;
  handleStyle?: CSSProperties;
  handleDataPort?: string;
  handleDataPortColor?: string;
  handleDataPortType?: string;
  handleTitle?: string;
}

export function LabeledHandle({
  className,
  labelClassName,
  handleClassName,
  handleStyle,
  handleDataPort,
  handleDataPortColor,
  handleDataPortType,
  handleTitle,
  title,
  position,
  type,
  id,
  isConnectable,
  isConnectableStart,
  isConnectableEnd,
  onConnect,
  isValidConnection,
  ...props
}: LabeledHandleProps) {
  return (
    <div
      title={handleTitle ?? title}
      className={cn('relative flex items-center', flexDirections[position], className)}
      {...props}
    >
      <BaseHandle
        id={id}
        type={type}
        position={position}
        isConnectable={isConnectable}
        isConnectableStart={isConnectableStart}
        isConnectableEnd={isConnectableEnd}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        className={cn('!static !transform-none', handleClassName)}
        style={handleStyle}
        data-port={handleDataPort}
        data-port-color={handleDataPortColor}
        data-port-type={handleDataPortType}
      />
      <label className={cn('px-2 text-[10px] font-medium text-foreground', labelClassName)}>
        {title}
      </label>
    </div>
  );
}
