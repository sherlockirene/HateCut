import {
  createProjectSnapshot, deleteProjectSnapshot, listProjectSnapshots, renameProjectSnapshot, restoreProjectSnapshot,
  type ProjectSnapshot as Snapshot,
} from "../../../platform/nativeProjectSnapshots";
import { History, Trash2, Search, GitBranch, ChevronDown, X, Plus, Check, Undo2, Pencil } from "lucide-react";
import { lazy, Suspense, useId, useMemo, useRef, useState } from "react";
import ConfirmationDialog from "../../../shared/confirmation/ConfirmationDialog";
import { projectError } from "../../projects/projectError";
import { formatCacheBytes } from "../../projects/projectFiles";
import { clockLabel } from "../../timeline/WorkspaceTimeline";
import { versionHistory, versionLanes } from "./snapshotTree";
import "./ProjectSnapshots.css";

const VersionCanvas = lazy(() => import("./VersionCanvas"));

export default function ProjectSnapshots({ path, revision, onRestore }: {
  path: string; revision: number; onRestore(result: { revision: number; change: number }): Promise<void>;
}) {
  const panelId = useId();
  const [items, setItems] = useState<Snapshot[]>([]);
  const [name, setName] = useState("");
  const [rename, setRename] = useState<{ id: number; name: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<{ op: "restore" | "delete"; item: Snapshot; revision: number }>();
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
    setConfirmation({ op, item, revision });
  }

  async function confirm() {
    if (!confirmation) return;
    const { op, item, revision } = confirmation;
    await run(async () => {
      if (op === "restore") {
        const restored = await restoreProjectSnapshot(path, item.id, revision);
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
  const visible = useMemo(() => versionHistory(items, query, branch && !!active), [items, query, branch, active]);
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const forks = useMemo(() => {
    const seen = new Set<number>();
    const result = new Set<number>();
    for (const item of items) {
      if (item.parentId == null) continue;
      if (seen.has(item.parentId)) result.add(item.parentId);
      seen.add(item.parentId);
    }
    return result;
  }, [items]);
  const dates = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
  const [selected, select] = useState<number>();
  const related = useMemo(() => {
    if (selected === undefined || !visible.some(item => item.id === selected)) return;
    const ids = new Set(items.filter(item => item.parentId === selected).map(item => item.id));
    let current = byId.get(selected);
    while (current && !ids.has(current.id)) {
      ids.add(current.id);
      current = current.parentId != null && current.parentId < current.id ? byId.get(current.parentId) : undefined;
    }
    return ids;
  }, [items, byId, selected, visible]);
  const graph = useMemo(() => versionLanes(visible), [visible]);
  const position = useRef<import("./VersionCanvas").MapPosition | null>(null);
  const [timeline, setTimeline] = useState(false);
  const [large, maximize] = useState(false);
  const [opened, show] = useState(false);
  const canvas = opened && !timeline && items.length > 0;
  const scope = useMemo(() => versionHistory(items,"",branch && !!active),[items,branch,active]);
  function details(item: Snapshot) {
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
  function historyList() {
    return <ul className="version-tree">{visible.map((item, index) => {
      const { lane, incoming, through, out } = graph.rows[index];
      const x = (col: number) => 11 + col * 12;
      const parent = item.parentId && item.parentId < item.id ? byId.get(item.parentId) : undefined;
      const forked = parent && (forks.has(parent.id) || parent.id !== visible[index + 1]?.id);
      return <li key={item.id} className="version-entry" data-related={related?.has(item.id)} data-active={item.active || undefined} data-parent={parent?.id} data-fork={forked || undefined}>
        <span className="version-rail" style={{ width: graph.width }} aria-hidden="true">
        <svg className="version-graph" width="100%" height="100%">
          {through.map(col => <line key={col} x1={x(col)} x2={x(col)} y2="100%" />)}
          {incoming.map(col => <path key={col} d={`M${x(col)} 0 C${x(col)} 17 ${x(lane)} 7 ${x(lane)} 24`} />)}
          {out && <line x1={x(lane)} x2={x(lane)} y1="24" y2="100%" />}
          <circle cx={x(lane)} cy="24" r={item.active ? 5 : 3.5} />
        </svg>
        </span>
        <details name={panelId + "-details"} onToggle={event => {
          event.stopPropagation();
          const open = event.currentTarget.open;
          select(previous => open ? item.id : previous === item.id ? undefined : previous);
        }}>
          <summary>
            <span className="version-description">
              <span className="version-title"><strong>{item.name}</strong>{item.active && <b>当前来源</b>}</span>
              <small>#{item.id}　{dates.format(item.createdMs)} · {clockLabel(item.durationFrames / 48000).split(".")[0]}</small>
              {parent && <small title={parent.name} className="version-parent"><GitBranch size={12} aria-hidden />源自 #{parent.id} · {parent.name}</small>}
              {!parent && item.parentId != null && <small>上级版本已删除</small>}
              {!item.lineageKnown && <small>旧快照 · 来源未记录</small>}
            </span>
            <ChevronDown size={16} aria-hidden />
          </summary>
          {details(item)}
        </details>
      </li>;
    })}</ul>;
  }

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
          search(""); restrict(false); select(undefined);
          setRename(undefined);
        }
      }}>
      <div className="version-heading">
        <History size={18} aria-hidden /><h2>工程版本</h2><span>{items.length} 个快照</span>
        {items.length > 0 && <button type="button" onClick={()=>setTimeline(!timeline)}>{timeline?"版本树":"时间列表"}</button>}
        {canvas && <button type="button" aria-label={large?"还原窗口":"最大化"} onClick={()=>maximize(!large)}>{large?"↙":"↗"}</button>}
        <button type="button" aria-label="关闭版本管理" onClick={() => panel?.hidePopover()}><X size={17} /></button>
      </div>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void run(async () => {
          await createProjectSnapshot(path, name);
          setName(""); search(""); restrict(false); select(undefined);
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
          : `恢复到「${confirmation?.item.name ?? ""}」。如果当前工程有未保存的更改，系统会先保存一个恢复点。`}
        confirmLabel={confirmLabel}
        destructive={deleting}
        icon={deleting ? <Trash2 size={22} /> : <History size={22} />}
        busy={busy}
        error={error}
        onConfirm={() => void confirm()}
      />
      {!items.length && !busy && <p>还没有快照。</p>}
      {busy && !items.length && <p role="status">正在读取版本…</p>}
      {items.length > 0 && <>
        <div className="version-filter">
          <label><Search size={14} aria-hidden /><input type="search" aria-label="搜索快照" placeholder="名称或 #编号"
            value={query} onChange={event => { select(undefined); search(event.target.value); }} /></label>
          {active && <button type="button" aria-pressed={branch} onClick={() => { select(undefined); restrict(!branch); }}>
            {branch ? <Check size={14} aria-hidden /> : <GitBranch size={14} aria-hidden />}当前分支</button>}
        </div>
        {canvas ? <Suspense fallback={<p role="status">正在排布版本…</p>}>
          <VersionCanvas position={position} items={scope} query={query} details={details} save={()=>nameInput.current?.focus()}/>
        </Suspense> : <div className="version-tree-scroll" key={String(branch) + query}>
          {visible.length ? historyList() : <p>没有匹配的版本。</p>}
        </div>}
      </>}
    </section>
  </div>;
}
