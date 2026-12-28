import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { integrationAction } from "./integrationAction";
import { CheckCircle2, RefreshCw, Plug, CircleAlert } from "lucide-react";
import type { IntegrationStatus, SkillVersionStatus, SkillVersionRestore } from "../../platform/nativeEditorHandoff";
import "./SkillVersionPopover.css";

export type SkillVersionActions = {
  prepare?(): Promise<SkillVersionStatus>;
  inspect?(): Promise<IntegrationStatus>;
  check(): Promise<SkillVersionStatus>;
  open(): Promise<void | string>;
  restore(ticket: string): Promise<SkillVersionRestore>;
};

const labels = {
  current: "已匹配", missing: "缺少文件", modified: "本机已修改", outdated: "需同步",
  unverified: "无法确认", external: "外部管理", mismatch: "不匹配",
} as const;

const notes = {
  unrecorded: "无法核对旧版本，保留现有 Skill。",
  modified: "有本机修改，不会自动覆盖。",
  newer: "本机版本较新，不降级。",
} as const;

function message(error: unknown) {
  const text = (error as { message?: string } | null)?.message;
  return text || "无法完成 Skill 操作，请重新检查。";
}

export function SkillVersionPopover({ actions, install, disabled }: {
  actions: SkillVersionActions;
  install(ticket: string): Promise<boolean>;
  disabled?: boolean;
}) {
  const [upgrade, setUpgrade] = useState("");
  const [integration, setIntegration] = useState<IntegrationStatus>();
  const [version, setVersion] = useState<SkillVersionStatus>();
  const [error, setError] = useState("");
  const [backup, setBackup] = useState("");
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const [writing, setWriting] = useState("");
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<string>();
  const sheet = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const sequence = useRef(0);
  const preparation = useRef<Promise<SkillVersionStatus> | undefined>(undefined);
  const id = useId();
  const state = version?.state;
  const canMigrate = state === "unrecorded" && version?.canMigrate;
  const missing = state === "missing";
  const action = integrationAction(version, integration);
  const protectedFiles = integration?.cli.state === "modified" || integration?.media === "modified";
  const ready = integration?.connected;
  const attention = Boolean(error || (upgrade && !ready) || integration?.needsSync);
  const busy = Boolean(disabled || checking || writing);

  const refresh = useCallback(async (preserveError = false, full = true) => {
    const token = ++sequence.current;
    setChecking(true);
    if (!preserveError) setError("");
    try {
      const result = full && actions.inspect ? await actions.inspect() : undefined;
      const status = result?.skill ?? await (!full && actions.prepare
        ? (preparation.current ??= actions.prepare()) : actions.check());
      if (token === sequence.current) {
        if (!full) setUpgrade(status.upgradeNote ?? "");
        setIntegration(result);
        setVersion(status);
      }
    } catch (failure) {
      if (token === sequence.current) {
        setIntegration(undefined);
        setVersion(undefined);
        if (!preserveError) setError(message(failure));
      }
    } finally {
      if (token === sequence.current) setChecking(false);
    }
  }, [actions.check, actions.inspect, actions.prepare]);

  useEffect(() => {
    void refresh(false, false);
    return () => { sequence.current++; };
  }, [refresh]);

  function positionCard() {
    const card = sheet.current;
    const bounds = button.current?.getBoundingClientRect();
    if (!card || !bounds) return;
    const width = Math.min(310, innerWidth - 24);
    card.style.left = Math.max(12, Math.min(bounds.right - width, innerWidth - width - 12)) + "px";
    card.style.top = Math.max(12, Math.min(bounds.bottom + 8, innerHeight - 96)) + "px";
    card.style.maxHeight = Math.max(64, innerHeight - bounds.bottom - 20) + "px";
  }

  useLayoutEffect(() => {
    if (!open) return;
    window.addEventListener("resize", positionCard);
    return () => window.removeEventListener("resize", positionCard);
  }, [open]);

  async function run(task: () => Promise<void>, progress = "正在处理…") {
    setWriting(progress);
    setUpgrade("");
    setError("");
    setBackup("");
    setNotice("");
    try { await task(); }
    catch (failure) {
      setError(message(failure));
      setConfirming(undefined);
      await refresh(true);
    } finally { setWriting(""); }
  }

  function installCurrent() {
    if (busy || !version || (!missing && !action)) return;
    void run(async () => {
      if (await install(version.ticket)) sheet.current?.hidePopover();
      await refresh();
    }, "正在同步…");
  }

  const warning = "会先备份，再替换为本版内置 Skill。本机修改不会留在当前 Skill。";
  const installed = state === "missing" ? "未安装" : state === "unrecorded" ? "未记录"
    : state === "modified" ? (version?.installedVersion ?? "有本机修改") : version?.installedVersion ?? "—";
  const note = protectedFiles ? "CLI 或媒体工具有本机修改，已保留原文件。请先移开修改过的文件，再重新检查。"
    : integration?.speechWorker === "mismatch" && version?.state === "current" ? "语音程序未匹配。请先同步，若仍未恢复，请修复应用安装。"
    : canMigrate ? "已核对旧版文件。安装将同时更新 CLI 和 Skill。"
    : state && state in notes ? notes[state as keyof typeof notes] : undefined;

  return <div className="skill-version-control" data-state={state} data-attention={attention || undefined}>
    <button ref={button} type="button" className="project-connect-codex"
      title={missing ? "安装本地 CLI 和播客剪辑技能" : state === "update" ? "剪辑 Skill 可更新" : "查看 Codex 剪辑 Skill 版本"}
      aria-label={missing ? undefined : state === "update" ? "连接 Codex，Skill 可更新" : "查看 Codex 剪辑 Skill 版本"}
      aria-haspopup={missing ? undefined : "dialog"} aria-expanded={missing ? undefined : open}
      aria-controls={missing ? undefined : id} popoverTarget={missing ? undefined : id}
      disabled={missing ? busy : disabled || (!version && checking)} onClick={missing ? installCurrent : undefined}>
      <Plug size={14} aria-hidden />{missing && writing ? writing : checking && !version ? "检查 Codex…" : version?.channel === "development" ? (missing ? "安装开发 Skill" : "开发版 Codex") : missing ? "安装 Skill" : "连接 Codex"}
    </button>
    {!missing && <div id={id} ref={sheet} popover="auto" role={open ? "dialog" : undefined} aria-label="Codex 剪辑 Skill 版本"
      className="skill-version-sheet codex-guide-card content-popover" tabIndex={-1}
      onBeforeToggle={event => {
        if (event.newState === "open") positionCard();
        else if (event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)) {
          button.current?.focus({ preventScroll: true });
        }
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (confirming) setConfirming(undefined);
          else event.currentTarget.hidePopover();
        }
      }}
      onToggle={event => {
        const visible = event.newState === "open";
        setOpen(visible);
        if (visible) {
          event.currentTarget.focus({ preventScroll: true });
          if (!writing) void refresh();
        } else {
          setConfirming(undefined);
          setBackup("");
          setNotice("");
        }
      }}>
      <header className="skill-version-header">
        <div>
          <strong>{writing || checking ? <RefreshCw size={16} aria-hidden /> : ready ? <CheckCircle2 size={16} aria-hidden /> : <CircleAlert size={16} aria-hidden />}
            {writing || (checking ? "正在检查…" : ready ? "Codex 已就绪" : "检查 Codex 集成")}</strong>
          <span>{version?.channel === "development" ? "开发版 · 仅当前开发工作区" : version?.channel === "release" ? "正式版 · 当前用户" : "本机集成"}</span>
        </div>
        <button type="button" className="skill-version-secondary" disabled={busy || Boolean(confirming)}
          aria-label="重新检查组件" title="重新检查组件" onClick={() => { setUpgrade(""); void refresh(); }}>
          <RefreshCw size={14} aria-hidden />
        </button>
      </header>
      <dl className="skill-version-rows" aria-busy={checking}>
        {integration && <>
          <dt>CLI {integration.cli.installedVersion ?? ""}</dt>
          <dd>{labels[integration.cli.state]}{integration.cli.state === "outdated" && integration.cli.bundledVersion ? " · " + integration.cli.bundledVersion : ""}</dd>
          <dt>语音程序</dt><dd>{labels[integration.speechWorker]}</dd>
          <dt>媒体工具</dt><dd>{labels[integration.media]}</dd>
        </>}
        <dt>已安装 Skill</dt><dd id={id + "-installed"}>{installed}</dd>
        <dt>内置 Skill</dt><dd>{version?.bundledVersion ?? "—"}</dd>
      </dl>
      {upgrade && <p className="skill-version-note" role="status">{upgrade}</p>}
      {confirming ? <p id={id + "-restore-warning"} className="skill-version-note" role="status">{warning}</p>
        : note && <p className="skill-version-note">{note}</p>}
      {checking && !version && <p className="skill-version-note" role="status">正在检查 Skill…</p>}
      {error && <p className="skill-version-note" role="alert">{error}</p>}
      {notice && <p className="skill-version-note" role="status">{notice}</p>}
      {backup && <p className="skill-version-note skill-version-backup" role="status">已恢复内置版。备份位置：{backup}</p>}
      <div className="skill-version-actions">
        <button type="button" className="skill-version-secondary"
          disabled={busy || !version?.canOpen} aria-describedby={version && !version.canOpen ? id + "-directory-unavailable" : undefined}
          title={version?.canOpen ? "打开 Skill 的安装根目录" : "Skill 安装目录还不存在"}
          onClick={() => void run(async () => { setNotice(await actions.open() || ""); })}>打开 Skill 目录</button>
        {version && !version.canOpen && <span className="codex-guide-sr" id={id + "-directory-unavailable"}>Skill 安装目录还不存在</span>}
        <div className="skill-version-choices">
          {state === "modified" && <>
            <button type="button" disabled={busy} className={confirming ? "skill-version-secondary" : "skill-version-update"}
              onClick={() => { setConfirming(confirming ? undefined : version?.ticket); setError(""); setNotice(""); }}>
              {confirming ? "取消" : "恢复内置版"}
            </button>
            {confirming && <button type="button" disabled={busy || confirming !== version?.ticket}
              className="skill-version-update" aria-describedby={id + "-restore-warning"}
              onClick={() => void run(async () => {
                const receipt = await actions.restore(confirming);
                setConfirming(undefined);
                setVersion(receipt.status);
                await refresh();
                setBackup(receipt.backupPath);
                sheet.current?.focus({ preventScroll: true });
              }, "正在恢复…")}>确认恢复</button>}
          </>}
          {action &&
            <button type="button" className="skill-version-update" disabled={busy} onClick={installCurrent}>
              {writing === "正在同步…" ? writing : action}
            </button>}
          {!version && error && <button type="button" className="skill-version-secondary" disabled={busy}
            onClick={() => void refresh()}>重新检查</button>}
        </div>
      </div>
    </div>}
  </div>;
}
