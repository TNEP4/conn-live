// Shared controls for the Settings panel and its sections (Agents lives in agents.tsx).
import { CaretDownIcon } from "@phosphor-icons/react";
import { Select, SelectContent, SelectItem, SelectItemText, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b px-5 py-4 last:border-b-0">
      <h3 className="mb-3 text-[12px] font-medium uppercase tracking-[0.06em] text-muted-foreground">{title}</h3>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px]">{label}</div>
        {hint && <div className="text-[12px] text-muted-foreground">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

/** A choice from a list. `icon` (B233): what each item wears before its words (a model's maker, a voice's avatar),
 *  in the list and in the closed field; an unknown value still gets one. */
export function Pick({ value, items, mono, onChange, label, icon }: { value: string; items: { value: string; label: string }[] | string[]; mono?: boolean; onChange: (v: string) => void; label: string; icon?: (value: string) => ReactNode }) {
  const list = (items as (string | { value: string; label: string })[]).map((i) => (typeof i === "string" ? { value: i, label: i } : i));
  if (value && !list.some((i) => i.value === value)) list.unshift({ value, label: value });
  return (
    <Select items={list} value={value} onValueChange={(v) => v && onChange(v as string)} aria-label={label}>
      <SelectTrigger className={cn("flex h-8 min-w-[168px] max-w-[240px] items-center justify-between gap-2 rounded-lg border bg-background px-2.5 text-[12.5px] hover:bg-muted", mono && "font-mono text-[12px]")}>
        <span className="flex min-w-0 items-center gap-2">
          {icon && value && <span className="flex shrink-0 items-center" data-pick-icon="">{icon(value)}</span>}
          <span className="truncate">
            <SelectValue />
          </span>
        </span>
        <CaretDownIcon size={12} className="shrink-0 text-muted-foreground" />
      </SelectTrigger>
      <SelectContent align="end" className="z-50 max-h-[320px] min-w-[200px] overflow-y-auto rounded-xl border bg-popover p-1 text-[13px] text-popover-foreground shadow-xl outline-none">
        {list.map((i) => (
          <SelectItem key={i.value} value={i.value} className={cn("flex cursor-default items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-muted", mono && "font-mono text-[12px]")}>
            {icon && <span className="flex shrink-0 items-center">{icon(i.value)}</span>}
            <SelectItemText>{i.label}</SelectItemText>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** S23 B307: off reads as off in both themes. In dark the off track was a shade off the popover and its thumb darker
 *  than both (it nearly vanished): there the off thumb is light on a stronger track. `disabled` reaches the switch (R8). */
export function OnOff({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <Switch checked={on} onCheckedChange={onChange} disabled={disabled} aria-label={label} className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-muted-foreground/30 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring data-[checked]:bg-foreground data-[disabled]:opacity-50 dark:bg-muted-foreground/40">
      <SwitchThumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow-sm transition-transform data-[checked]:translate-x-[18px] dark:data-[unchecked]:bg-foreground/90" />
    </Switch>
  );
}
