// The panel: Chat, Telemetry, Files (tabs) or Settings, in the right-hand slot.
import { ArrowCounterClockwiseIcon, ChatsCircleIcon, FileTextIcon, FolderIcon, ImageIcon, PulseIcon, ScrollIcon } from "@phosphor-icons/react";
import type { createFileInputController } from "@ui-sdk/react/file-input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { visibleArtifacts } from "@/lib/artifact-kind";
import { useStore } from "@/lib/store";
import { focusArtifact, setLayout } from "@/lib/view";
import { cn } from "@/lib/utils";
import { archiveArtifact } from "@/lib/ui";
import { iconOf, tabLabel } from "./artifacts";
import { ChatPanel } from "./chat";
import { fmtSize, PANEL, PANEL_HEAD, RegionControls, TAB } from "./primitives";
import { SettingsPanel } from "./settings";
import { TelemetryPanel } from "./telemetry";
import { TranscriptPanel } from "./transcript";

function FilesView() {
  const all = useStore((s) => s.artifacts);
  const artifacts = visibleArtifacts(all);
  const archived = all.filter((a) => a.archived); // v1.10: off the tab bar, still here
  const chat = useStore((s) => s.chat);
  const folder = useStore((s) => s.folder);
  const attachments = chat.flatMap((m) => m.attachments || []);
  const row = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-muted";
  return (
    <div className="h-full overflow-y-auto px-3 py-3">
      {folder && <div className="mb-3 truncate px-2 font-mono text-[12px] text-muted-foreground" title={folder}>{folder}/</div>}
      <div className="px-2 pb-1 text-[11.5px] font-medium uppercase tracking-[0.06em] text-muted-foreground">artifacts/</div>
      {artifacts.length === 0 && <div className="px-2 py-1.5 text-[12.5px] text-muted-foreground">None yet</div>}
      {artifacts.map((a) => (
        <button key={a.id} type="button" className={row} onClick={() => focusArtifact(a.id)}>
          <span className="shrink-0 text-muted-foreground [&_svg]:size-[15px]">{iconOf(a)}</span>
          <span className="truncate">{a.name}</span>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">{tabLabel(a) !== a.name ? a.kind : ""} v{a.version}</span>
        </button>
      ))}
      {archived.length > 0 && (
        <>
          <div className="mt-4 px-2 pb-1 text-[11.5px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Archived</div>
          {archived.map((a) => (
            <div key={a.id} className={cn(row, "group/arch")} data-archived={a.id}>
              <span className="shrink-0 text-muted-foreground [&_svg]:size-[15px]">{iconOf(a)}</span>
              <button type="button" className="truncate text-left text-muted-foreground" title="Bring it back and open it" onClick={() => void archiveArtifact(a, false).then(() => focusArtifact(a.id))}>
                {a.name}
              </button>
              <button type="button" className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted-foreground hover:bg-background hover:text-foreground" onClick={() => void archiveArtifact(a, false)}>
                <ArrowCounterClockwiseIcon size={12} /> Restore
              </button>
            </div>
          ))}
        </>
      )}
      <div className="mt-4 px-2 pb-1 text-[11.5px] font-medium uppercase tracking-[0.06em] text-muted-foreground">attachments/</div>
      {attachments.length === 0 && <div className="px-2 py-1.5 text-[12.5px] text-muted-foreground">Drop files anywhere to attach them</div>}
      {attachments.map((a) => (
        <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className={row}>
          {a.kind === "image" ? <ImageIcon size={15} className="shrink-0 text-muted-foreground" /> : <FileTextIcon size={15} className="shrink-0 text-muted-foreground" />}
          <span className="truncate">{a.name}</span>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">{fmtSize(a.size)}</span>
        </a>
      ))}
    </div>
  );
}

// the four tabs with their names, the gap and the two buttons take 427px inside the header's padding (S24 B324: measured
// in Chromium with the built CSS, Geist 13px; S23 guessed 438): under 436px there, icons only. The default panel beside
// the stage (456) leaves 438px: names, 11px clear of the buttons; the close X keeps the header's own 8px margin
const TAB_NAME = "@max-[436px]/head:sr-only";

export function Panel({ fileController }: { fileController: ReturnType<typeof createFileInputController> }) {
  const layout = useStore((s) => s.layout);
  const full = layout.panel === "full";
  const tab = layout.panelTab && layout.panelTab !== "settings" ? layout.panelTab : "chat";
  if (layout.panelTab === "settings") return <SettingsPanel />;
  return (
    <aside className={cn(PANEL, "size-full m-fade")}>
      <Tabs value={tab} onValueChange={(v) => v && setLayout({ panelTab: v as typeof tab }, "panel")} className="flex h-full flex-col">
        {/* S23 B312: the tabs never run under the buttons: the list may shrink, and in a narrow panel the tabs keep their
            icons and say their names to screen readers only, so the close X keeps the header's own margin */}
        <div className={cn(PANEL_HEAD, "@container/head")}>
          <TabsList aria-label="Panel" className="flex min-w-0 gap-0.5">
            <TabsTab value="chat" className={TAB}>
              <ChatsCircleIcon size={16} />
              <span className={TAB_NAME}>Chat</span>
            </TabsTab>
            <TabsTab value="transcript" className={TAB}>
              <ScrollIcon size={16} />
              <span className={TAB_NAME}>Transcript</span>
            </TabsTab>
            <TabsTab value="telemetry" className={TAB}>
              <PulseIcon size={16} />
              <span className={TAB_NAME}>Telemetry</span>
            </TabsTab>
            <TabsTab value="files" className={TAB}>
              <FolderIcon size={16} />
              <span className={TAB_NAME}>Assets</span>
            </TabsTab>
          </TabsList>
          <RegionControls full={full} label="panel" onToggleFull={() => setLayout({ panel: full ? "open" : "full" }, "panel")} onClose={() => setLayout({ panel: "hidden" }, "panel")} />
        </div>
        <TabsPanel value="chat" keepMounted className="m-fade min-h-0 flex-1 data-[hidden]:hidden">
          <ChatPanel fileController={fileController} />
        </TabsPanel>
        <TabsPanel value="transcript" className="m-fade min-h-0 flex-1">
          {tab === "transcript" && <TranscriptPanel />}
        </TabsPanel>
        <TabsPanel value="telemetry" className="m-fade min-h-0 flex-1">
          {tab === "telemetry" && <TelemetryPanel />}
        </TabsPanel>
        <TabsPanel value="files" className="m-fade min-h-0 flex-1">
          {tab === "files" && <FilesView />}
        </TabsPanel>
      </Tabs>
    </aside>
  );
}
