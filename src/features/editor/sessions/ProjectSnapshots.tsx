import {
  createProjectSnapshot, deleteProjectSnapshot, listProjectSnapshots, renameProjectSnapshot, restoreProjectSnapshot,
  type ProjectSnapshot as Snapshot,
} from "../../../platform/nativeProjectSnapshots";
import { History, Trash2, Search, GitBranch, X, Plus, Check, Undo2, Pencil } from "lucide-react";
import { lazy, Suspense, useId, useMemo, useRef, useState } from "react";
import ConfirmationDialog from "../../../shared/confirmation/ConfirmationDialog";
import { projectError } from "../../projects/projectError";
import { formatCacheBytes } from "../../projects/projectFiles";
import { clockLabel } from "../../timeline/WorkspaceTimeline";
import { durationDelta, versionHistory, versionSummary } from "./versionHistory";
import "./ProjectSnapshots.css";

const VersionCanvas = lazy(() => import("./VersionCanvas"));

export default function ProjectSnapshots({ path, revision, change, durationFrames, onRestore }: {
  path: string; revision: number; change?: number; durationFrames?: number; onRestore(result: { revision: number; change: number }): Promise<void>;
}) {
  const panelId = useId();
  const [items, setItems] = useState<Snapshot[]>([]);
  const [name, setName] = useState("");
  const [rename, setRename] = useState<{ id: number; name: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<{ op: "restore" | "delete"; item: Snapshot; revision: number; change?: number }>();
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const confirmationTrigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const reload = async () => setItems(await listProjectSnapshots(path));
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(projectError(failure)); }
    finally { setBusy(false); }
  }

  function requestConfirmation(op: "restore" | "delete", item: Snapshot, button: HTMLButtonElement) {
    confirmationTrigger.current = button;
    setError("");
    setConfirmation({ op, item, revision, change });
  }

  const stale = confirmation?.op === "restore" &&
    (confirmation.revision !== revision || confirmation.change !== change);
  async function confirm() {
    if (!confirmation || stale) return;
    const { op, item, revision, change } = confirmation;
    await run(async () => {
      if (op === "restore") {
        const restored = await restoreProjectSnapshot(path, item.id, revision, change);
        setConfirmation(undefined);
        await onRestore(restored);
      } else {
        await deleteProjectSnapshot(path, item.id);
        confirmationTrigger.current = null;
        setConfirmation(undefined);
      }
      await reload();
    });
  }

  const [query, search] = useState("");
  const [branch, restrict] = useState(false);
  const active = items.find(item => item.active);
  const position = useRef<import("./VersionCanvas").MapPosition | null>(null);
  const [large, maximize] = useState(false);
  const [opened, show] = useState(false);
  const canvas = opened && items.length > 0;
  const scope = useMemo(() => versionHistory(items,"",branch && !!active),[items,branch,active]);
  function details(item: Snapshot) {
    const summary = versionSummary(items, item);
    return (
      <div className="version-extra">
        {rename?.id === item.id ? <form onSubmit={event => {
          event.preventDefault();
          if (!rename.name.trim()) return;
          void run(async () => {
            await renameProjectSnapshot(path, item.id, rename.name);
            setRename(undefined);
            await reload();
          });
        }}>
          <input aria-label="新的快照名称" value={rename.name} maxLength={120} required autoFocus
            onChange={event => setRename({ id: item.id, name: event.target.value })} />
          <button disabled={busy || !rename.name.trim()}>保存</button>
          <button type="button" disabled={busy} onClick={() => setRename(undefined)}>取消</button>
        </form> : <>
          <div>
            {summary && <small>{summary}</small>}
            {item.addedBytes > 0 && <small>新增 {formatCacheBytes(item.addedBytes)}</small>}
            {(item.transcriptionPending > 0 || item.alignmentPending > 0) && <small>
              {[
                item.transcriptionPending > 0 && `${item.transcriptionPending} 段待转写`,
                item.alignmentPending > 0 && `${item.alignmentPending} 段待对齐`,
              ].filter(Boolean).join(" · ")}
            </small>}
          </div>
          <div className="version-actions">
            <button type="button" disabled={busy} onClick={event => requestConfirmation("restore", item, event.currentTarget)}><Undo2 size={14} aria-hidden />恢复</button>
            <button type="button" disabled={busy} onClick={() => setRename({ id: item.id, name: item.name })}><Pencil size={13} aria-hidden />重命名</button>
            <button type="button" disabled={busy} onClick={event => requestConfirmation("delete", item, event.currentTarget)}><Trash2 size={14} aria-hidden />删除</button>
          </div>
        </>}
      </div>
    );
  }
  const target = confirmation?.item;
  const preview = target ? [
    `恢复到 #${target.id}「${target.name}」 · ${clockLabel(target.durationFrames / 48000).split(".")[0]}。`,
    durationFrames !== undefined && !stale && `较当前工作区${durationDelta(target.durationFrames - durationFrames)}。`,
    target.transcriptionPending > 0 && `仍有 ${target.transcriptionPending} 段待转写。`,
    target.alignmentPending > 0 && `仍有 ${target.alignmentPending} 段待对齐。`,
    "未保存的更改会先存为恢复点。",
  ].filter(Boolean).join("") : "";
  const deleting = confirmation?.op === "delete";
  const confirmLabel = deleting ? "删除快照" : "恢复快照";

  return <div className="project-snapshots">
    <button type="button" popoverTarget={panelId} className="editor-icon" aria-label="工程版本" title="工程版本">
      <History size={16} aria-hidden />
    </button>
    <section ref={setPanel} id={panelId} popover="auto" data-canvas={canvas || undefined} data-large={large || undefined} className="project-snapshots-panel content-popover" aria-label="工程快照列表" aria-busy={busy}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        show(event.newState === "open");
        if (event.newState === "open") void run(reload);
        else {
          setConfirmation(undefined);
          search(""); restrict(false);
          setRename(undefined);
        }
      }}>
      <div className="version-heading">
        <History size={18} aria-hidden /><h2>工程版本</h2><span>{items.length} 个快照</span>
        {canvas && <button type="button" aria-label={large?"还原窗口":"最大化"} onClick={()=>maximize(!large)}>{large?"↙":"↗"}</button>}
        <button type="button" aria-label="关闭版本管理" onClick={() => panel?.hidePopover()}><X size={17} /></button>
      </div>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void run(async () => {
          await createProjectSnapshot(path, name);
          setName(""); search(""); restrict(false);
          await reload();
        });
      }}>
        <input ref={nameInput} aria-label="快照名称" placeholder="例如：转写完成" value={name} maxLength={120}
          onChange={(event) => setName(event.target.value)} required />
        <button disabled={busy || !name.trim()}><Plus size={15} aria-hidden />保存快照</button>
      </form>
      {error && !confirmation && <p role="alert">{error}</p>}
      {/* Keep the modal above the native popover by rendering it inside the top layer. */}
      <ConfirmationDialog
        container={panel}
        open={!!confirmation}
        onOpenChange={open => {
          if (!open) {
            setError("");
            setConfirmation(undefined);
          }
        }}
        restoreFocus={() => {
          const button = confirmationTrigger.current;
          (button?.isConnected && !button.disabled ? button : nameInput.current)?.focus();
        }}
        title={`${confirmLabel}？`}
        description={deleting
          ? `删除「${confirmation?.item.name ?? ""}」后，将无法从这个快照恢复工程。`
          : preview}
        confirmLabel={confirmLabel}
        destructive={deleting}
        icon={deleting ? <Trash2 size={22} /> : <History size={22} />}
        busy={busy}
        confirmDisabled={stale}
        error={stale ? "工作区已更新，请取消后重新选择版本。" : error}
        onConfirm={() => void confirm()}
      />
      {!items.length && !busy && <p>还没有快照。</p>}
      {busy && !items.length && <p role="status">正在读取版本…</p>}
      {items.length > 0 && <>
        <div className="version-filter">
          <label><Search size={14} aria-hidden /><input type="search" aria-label="搜索快照" placeholder="名称或 #编号"
            value={query} onChange={event => { search(event.target.value); }} /></label>
          {active && <button type="button" aria-pressed={branch} onClick={() => { restrict(!branch); }}>
            {branch ? <Check size={14} aria-hidden /> : <GitBranch size={14} aria-hidden />}当前分支</button>}
        </div>
        {canvas && <Suspense fallback={<p role="status">正在排布版本…</p>}>
          <VersionCanvas position={position} items={scope} query={query} details={details} save={()=>nameInput.current?.focus()}/>
        </Suspense>}
      </>}
    </section>
  </div>;
}
