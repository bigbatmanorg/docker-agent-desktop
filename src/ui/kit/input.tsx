// Ported from apps/desktop/src/components/ui/input.tsx (old project, MIT).
import * as React from 'react';
import { cn } from '../utils.ts';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, type, ...props }, ref) => (
  <input ref={ref} type={type} className={cn('flex h-8 w-full rounded-md border border-input bg-background px-2.5 py-1 text-[13px] placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50', className)} {...props} />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn('flex w-full rounded-md border border-input bg-background px-2.5 py-2 text-[13px] placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 resize-none', className)} {...props} />
));
Textarea.displayName = 'Textarea';

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('text-xs font-medium text-muted-foreground', className)} {...props} />;
}
