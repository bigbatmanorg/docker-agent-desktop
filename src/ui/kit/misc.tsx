// Ported from apps/desktop/src/components/ui/misc.tsx (old project, MIT).
import * as SelectPrimitive from '@radix-ui/react-select';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Check, ChevronDown } from 'lucide-react';
import * as React from 'react';
import { cn } from '../utils.ts';

export function Switch({ className, ...props }: React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root className={cn('peer inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent bg-input transition-colors data-[state=checked]:bg-primary disabled:opacity-50', className)} {...props}>
      <SwitchPrimitive.Thumb className="pointer-events-none block size-4 rounded-full bg-background shadow transition-transform data-[state=checked]:translate-x-4" />
    </SwitchPrimitive.Root>
  );
}

export const Tabs = TabsPrimitive.Root;
export function TabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn('inline-flex h-8 items-center gap-0.5 border-b border-border px-1', className)} {...props} />;
}
export function TabsTrigger({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return <TabsPrimitive.Trigger className={cn('-mb-px inline-flex h-8 items-center gap-1 border-b-2 border-transparent px-2 text-xs font-medium text-muted-foreground data-[state=active]:border-primary data-[state=active]:text-foreground', className)} {...props} />;
}
export const TabsContent = TabsPrimitive.Content;

export interface SelectOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
}
export function Select({ value, onValueChange, options, placeholder, ariaLabel, className, disabled }: { value: string | undefined; onValueChange: (v: string) => void; options: SelectOption[]; placeholder?: string; ariaLabel: string; className?: string; disabled?: boolean }) {
  return (
    <SelectPrimitive.Root value={value ?? ''} onValueChange={onValueChange} {...(disabled !== undefined ? { disabled } : {})}>
      <SelectPrimitive.Trigger aria-label={ariaLabel} className={cn('inline-flex h-8 min-w-0 items-center justify-between gap-1 rounded-md border border-input bg-background px-2 text-[13px] disabled:opacity-50', className)}>
        <span className="truncate">
          <SelectPrimitive.Value placeholder={placeholder ?? 'Select…'} />
        </span>
        <ChevronDown className="size-3.5 opacity-60" />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content position="popper" sideOffset={4} className="z-50 max-h-80 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border bg-popover shadow-md">
          <SelectPrimitive.Viewport className="p-1">
            {options.map((o) => (
              <SelectPrimitive.Item key={o.value} value={o.value} {...(o.disabled ? { disabled: true } : {})} className="relative flex cursor-default select-none items-center rounded-sm py-1.5 pl-6 pr-2 text-[13px] outline-none focus:bg-accent data-[disabled]:opacity-50">
                <SelectPrimitive.ItemIndicator className="absolute left-1.5">
                  <Check className="size-3.5" />
                </SelectPrimitive.ItemIndicator>
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      {icon ? <div className="text-muted-foreground [&_svg]:size-8">{icon}</div> : null}
      <div className="text-sm font-semibold">{title}</div>
      {children ? <div className="max-w-md text-xs text-muted-foreground">{children}</div> : null}
      {action}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span role="status" aria-label="Loading" className={cn('inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent', className)} />;
}

/** A Settings section (milestone 22): icon and heading, then the section's own content. */
export function SettingsSection({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="flex items-center gap-2 text-[13px] font-semibold [&_svg]:size-4 [&_svg]:text-muted-foreground">
        {icon} {title}
      </h3>
      {children}
    </section>
  );
}
