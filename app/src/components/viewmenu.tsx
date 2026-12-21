// The view menu (design 15): every layout choice behind one minimal control at the top right, beside the
// Settings cog. Four schematic thumbnails for the presets, then the panel tabs, each with its shortcut.
import { CaretDownIcon, ChatsCircleIcon, CheckIcon, FolderIcon, PulseIcon, SidebarSimpleIcon } from "@phosphor-icons/react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import type { ReactNode } from "react";
import { visibleArtifacts } from "@/lib/artifact-kind";
import { useStore } from "@/lib/store";
import type { PanelTab, PresetName } from "@/lib/types";
import { cn } from "@/lib/utils";
import { applyPreset, currentPreset, PRESET_ORDER, showPanel } from "@/lib/view";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl+";

const LABEL: Record<PresetName, string> = { talk: "Talk", work: "Work", focus: "Focus", review: "Review" };

function Schematic({ id }: { id: PresetName }) {
  const orb = <span className="conn-pearl size-2.5 rounded-full" />;
  const box = "rounded-[3px] bg-foreground/15";
  return (
    <span className="flex h-9 w-14 items-center gap-[3px] rounded-md border bg-background p-[4px]">
      {id === "talk" && <span className="grid flex-1 place-items-center">{orb}</span>}
      {id === "work" && (
        <>
          <span className="grid w-4 place-items-center">{orb}</span>
          <span className={cn(box, "h-full flex-1")} />
        </>
      )}
      {id === "focus" && (
        <span className={cn(box, "relative h-full flex-1")}>
          <span className="absolute left-[5px] top-[5px] h-[8px] w-[12px] rounded-[2px] border border-foreground/40" />
          <span className="absolute bottom-[5px] right-[6px] size-[7px] rounded-full border border-foreground/40" />
        </span>
      )}
      {id === "review" && (
        <span className={cn(box, "flex h-full flex-1 flex-col justify-center gap-[3px] px-[5px]")}>
          <span className="h-[2px] w-3/4 rounded-full bg-foreground/45" />
          <span className="h-[2px] w-1/2 rounded-full bg-foreground/45" />
          <span className="h-[2px] w-2/3 rounded-full bg-foreground/45" />
        </span>
      )}
    </span>
  );
}

const PANEL_ITEMS: [Exclude<PanelTab, "settings">, string, ReactNode, string][] = [
  ["chat", "Chat", <ChatsCircleIcon key="c" size={16} />, "J"],
  ["telemetry", "Telemetry", <PulseIcon key="t" size={16} />, "T"],
  ["files", "Assets", <FolderIcon key="f" size={16} />, "F"],
];

export function ViewMenu() {
  const layout = useStore((s) => s.layout);
  const hasArtifacts = useStore((s) => visibleArtifacts(s.artifacts).length > 0);
  const observer = useStore((s) => s.control === "other");
  const preset = currentPreset(layout) ?? "work";
  const panelTab = layout.panel !== "hidden" && layout.panelTab !== "settings" ? layout.panelTab : undefined;
  const item = "flex h-8 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-40";
  return (
    <Menu>
      <MenuTrigger
        aria-label="View"
        title={`View · ${MOD}1-4`}
        className="flex h-9 items-center gap-1 rounded-lg px-2 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:text-foreground"
      >
        <SidebarSimpleIcon size={17} />
        <CaretDownIcon size={11} />
      </MenuTrigger>
      <MenuContent align="end" sideOffset={6} className="z-50 w-[288px] rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none">
        <div className="grid grid-cols-4 gap-1 p-1">
          {PRESET_ORDER.map((id, i) => {
            const disabled = observer || ((id === "focus" || id === "work") && !hasArtifacts);
            return (
              <MenuItem
                key={id}
                value={id}
                disabled={disabled}
                onSelect={() => applyPreset(id)}
                title={`${LABEL[id]} · ${MOD}${i + 1}${disabled && !observer ? " (nothing on stage yet)" : ""}`}
                className={cn(
                  "flex cursor-default flex-col items-center gap-1.5 rounded-xl p-1.5 text-[11.5px] text-muted-foreground outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-40",
                  preset === id && "bg-muted text-foreground",
                )}
              >
                <span className={cn("rounded-[9px] p-[2px]", preset === id ? "ring-2 ring-foreground" : "")}>
                  <Schematic id={id} />
                </span>
                <span>{LABEL[id]}</span>
              </MenuItem>
            );
          })}
        </div>
        <MenuSeparator className="my-1 h-px bg-border" />
        {PANEL_ITEMS.map(([v, label, icon, key]) => (
          <MenuItem key={v} value={v} disabled={observer} onSelect={() => showPanel(v)} className={item}>
            <span className="text-muted-foreground">{icon}</span>
            <span className="flex-1">{label}</span>
            {panelTab === v && <CheckIcon size={14} weight="bold" />}
            <span className="font-mono text-[11px] text-muted-foreground">
              {MOD}
              {key}
            </span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
