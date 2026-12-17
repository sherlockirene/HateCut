import { useEffect, useRef, useState } from "react";
import {
  chooseComponentDirectory, openNativeReferenceModelLink, readOrSelectNativeProfiles, referenceModelLinks, requestComponent as request,
  type ComponentCatalog as State, type ComponentItem as Item, type ComponentId as Id, type NativeProfiles, type ReferenceModelLink,
} from "../../platform/nativeComponents";
import { AudioLines, PackageOpen, Text, X, Cpu, ScanText, Activity, Captions, Trash2, ChevronDown } from "lucide-react";
import { formatCacheBytes } from "../projects/projectFiles";
import { NativeProfileControl } from "./NativeProfileControl";
import "./ComponentManager.css";

const options = {
  sensevoice: { name: "语音识别", icon: AudioLines, description: "转写与情绪 · INT8", original: "SenseVoiceSmall · FunAudioLLM / Alibaba Group" },
  "sensevoice-coreml": { name: "Apple 芯片加速转写", icon: Cpu, description: "SenseVoiceSmall · Core ML", original: "SenseVoiceSmall · ModelScope / Alibaba Group" },
  align: { name: "字级对齐", icon: ScanText, description: "逐字时间戳", original: "FunASR fa-zh · Alibaba Group" },
  vad: { name: "语音检测", icon: Activity, description: "识别音频中的说话区间", original: "Silero VAD v6 · Silero Team" },
  punctuate: { name: "智能标点", icon: Text, description: "转写补标点 · INT8", original: "CT-Transformer · FunASR / Alibaba Group" },
  runtime: { name: "推理运行库", icon: Cpu, description: "ONNX 模型共用" },
  media: { name: "完整 FFmpeg", icon: Captions, description: "扩展解码与 ffprobe" },
};
function modelOriginal(id: Id) {
  const option = options[id];
  return "original" in option ? option.original : undefined;
}
type Target = Id | "all";
type AsrModel = State["asrModel"];
const setupModels = (asr: AsrModel = "sensevoice"): Id[] =>
  ["runtime", ...(asr ? [asr] : []), "align", "vad", "punctuate"];
const order = Object.keys(options) as Id[];
const rows = (state?: State): Item[] => order
  .filter(id => id !== "sensevoice-coreml" || state?.models.some(item => item.id === id))
  .map(id => state?.models.find(item => item.id === id) ?? { id, installed: false, bytes: 0 });
const installedIds = (items: Item[]): Id[] => items.filter(item => item.installed).map(item => item.id);
const hasPlans = (items: Item[], ids: Id[]) => ids.every(id => items.find(item => item.id === id)?.available);
export const speechReady = (installed: Id[], asr?: AsrModel) =>
  setupModels(asr).filter(id => id !== "punctuate").every(id => installed.includes(id));

export function modelQueue(target: Target, installed: Id[], asr?: AsrModel): Id[] {
  if (target === "all") {
    const setup = setupModels(asr);
    const missing = setup.filter(id => !installed.includes(id));
    return missing.length ? missing : setup;
  }
  if (target === "runtime" || target === "media" || target === "sensevoice-coreml" || installed.includes("runtime")) return [target];
  return ["runtime", target];
}

function provider(url: string) {
  if (url.startsWith("/")) return "本地目录";
  try {
    const { hostname, pathname } = new URL(url);
    if (hostname === "github.com" && pathname.startsWith("/k2-fsa/sherpa-onnx/")) return "sherpa-onnx";
    if (hostname === "raw.githubusercontent.com" && pathname.startsWith("/SYSTRAN/faster-whisper/")) return "faster-whisper";
    if (hostname === "github.com" && pathname.includes("/releases/download/")) return "GitHub Releases";
    return hostname;
  } catch { return "自定义源"; }
}

let selectedDirectory = "";
let prompted = false;

export default function ComponentManager({ onReady, suggest, onSubtitle, welcomeReference }: {
  onReady?: () => void; suggest?: boolean; onSubtitle?: () => void; welcomeReference?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const referenceDialog = useRef<HTMLDialogElement>(null);
  const referenceCancel = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<State>();
  const [profiles, setProfiles] = useState<NativeProfiles>();
  const [switching, setSwitching] = useState(false);
  const profileSequence = useRef(0);
  const [profileError, setProfileError] = useState("");
  const [checking, setChecking] = useState(false);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const [source, setSource] = useState(selectedDirectory);
  const [expanded, setExpanded] = useState<Id>();
  const [queued, setQueued] = useState<Id[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<Id>();
  const [batch, setBatch] = useState<Id[]>([]);
  const [pausing, setPausing] = useState(false);
  const running = !!busy || batch.length > 0 || switching;
  const [confirm, setConfirm] = useState<Id>();
  const [error, setError] = useState("");
  const [enablingReference, setEnablingReference] = useState(false);
  const [retryReferenceInstall, setRetryReferenceInstall] = useState(false);
  const [referenceAgreement, setReferenceAgreement] = useState(false);
  const [referenceLocalOnly, setReferenceLocalOnly] = useState(false);
  const welcomeProbed = useRef(false);
  const [referenceRetryTarget, setReferenceRetryTarget] = useState<Target>();
  const consentPending = useRef(false);
  const [paused, setPaused] = useState<Target>();

  const [choosing, setChoosing] = useState(false);
  const [plan, setPlan] = useState<Id>();
  const pendingResume = useRef(false);
  const ready = useRef(onReady);
  ready.current = onReady;

  function report(e: unknown) {
    const failure = e as { message?: string };
    setError(failure?.message || String(e));
  }
  async function refresh(input = source.trim()) {
    const token = ++sequence.current;
    setChecking(true);
    setError("");
    setNotice("");
    setPlan(undefined);
    setConfirm(undefined);
    try {
      const catalog = await request("catalog", "", input);
      if (token === sequence.current && mounted.current) {
        setState(catalog);
        setReferenceLocalOnly(false);
        return catalog;
      }
    } catch (e) { if (token === sequence.current) report(e); }
    finally { if (token === sequence.current) setChecking(false); }
  }

  async function loadProfiles(id?: string) {
    const ticket = ++profileSequence.current;
    if (id) { setSwitching(true); setNotice(""); }
    setProfileError("");
    try {
      const next = await readOrSelectNativeProfiles(id);
      if (ticket !== profileSequence.current || !mounted.current) return;
      setProfiles(next);
      if (id) {
        setState(old => old && ({ ...old, asrModel: next.current === "python" ? null :
          next.asrSelection === "apple-coreml" ? "sensevoice-coreml" : "sensevoice" }));
        setNotice(next.asrReady === false ? "请安装所选转写模型后再开始任务。" : "已切换，后续任务使用新后端");
        window.dispatchEvent(new Event("podcast-components-changed"));
      }
    } catch (failure) {
      if (ticket !== profileSequence.current || !mounted.current) return;
      setProfileError((failure as { message?: string })?.message || "无法核对本机推理后端，请重新检查。");
      if (id) {
        try {
          const next = await readOrSelectNativeProfiles();
          if (ticket === profileSequence.current) setProfiles(next);
        } catch { if (ticket === profileSequence.current) setProfiles(undefined); }
      }
    } finally { if (id && ticket === profileSequence.current) setSwitching(false); }
  }

  async function show(automatic = false) {
    if (running) { if (!ref.current?.open) ref.current?.showModal(); return; }
    try {
      const local = await request("list");
      if (!mounted.current || ref.current?.open) return;
      if (automatic && (prompted || local.override || (local.source === "" && !selectedDirectory) || speechReady(local.models.filter(i => i.installed).map(i => i.id), local.asrModel) ||
        document.querySelector('dialog[open], [role="alertdialog"]'))) return;
      if (automatic && local.hasSpeechPreference) {
        const available = await readOrSelectNativeProfiles();
        if (!mounted.current || ref.current?.open || available.current === "python" ||
          available.profiles.some(p => !p.managed && p.id === available.current)) return;
      }
      if (suggest) prompted = true;
      setState(local);
      setProfiles(undefined);
      if ((!onReady && !automatic) || local.models.some(item => item.id === "sensevoice-coreml")) void loadProfiles();
      ref.current?.showModal();
      setSource(selectedDirectory);
      if (local.referenceConsent?.configured) setReferenceLocalOnly(true);
      else void refresh(selectedDirectory);
    } catch (e) {
      if (!automatic) { ref.current?.showModal(); report(e); }
    }
  }

  useEffect(() => {
    mounted.current = true;
    if (suggest && !prompted && typeof window !== "undefined") void show(true);
    return () => { mounted.current = false; };
  }, [suggest]);
  useEffect(() => {
    if (!welcomeReference || welcomeProbed.current) return;
    welcomeProbed.current = true;
    void request("list").then(local => {
      const terms = local.referenceConsent;
      if (!mounted.current || !terms?.configured || terms.accepted || terms.dismissed ||
        ref.current?.open || document.querySelector('dialog[open], [role="alertdialog"]')) return;
      setState(local);
      setReferenceAgreement(true);
    }).catch(() => { /* The manually opened component panel can report unavailable local status. */ });
  }, [welcomeReference]);

  async function pick() {
    setChoosing(true);
    try {
      const dir = await chooseComponentDirectory();
      if (dir) { selectedDirectory = dir; setSource(dir); void refresh(dir); }
      return dir;
    } catch (e) { report(e); } finally { setChoosing(false); }
  }
  const items = rows(state);
  const installed = installedIds(items);
  const complete = setupModels(state?.asrModel).every(id => installed.includes(id));
  const missing = modelQueue("all", installed, state?.asrModel);
  const canInstall = (ids: Id[]) => hasPlans(items, ids);
  const amount = items.reduce((sum, item) => sum + (missing.includes(item.id) ? item.available?.download ?? 0 : 0), 0);
  const disabled = running || choosing || checking || enablingReference;
  const needsRuntime = !installed.includes("runtime");
  const offline = state?.source?.startsWith("/");
  const noSource = state?.source === "";
  const reference = state?.referenceConsent;
  const referenceLocked = reference?.configured === true && !reference.accepted;
  const referenceCatalogFailed = reference?.accepted === true && !referenceLocalOnly && (!!referenceRetryTarget || (!complete && !canInstall(missing)));

  useEffect(() => {
    const dialog = referenceDialog.current;
    if (referenceAgreement && dialog && !dialog.open) {
      dialog.showModal();
      referenceCancel.current?.focus();
    }
  }, [referenceAgreement]);

  function dismissReference() {
    referenceDialog.current?.close();
    setReferenceAgreement(false);
  }

  function requestInstall(target: Target) {
    if (disabled) return;
    if (referenceLocked && target !== "media") {
      setError("");
      setReferenceAgreement(true);
      return;
    }
    if (reference?.accepted && referenceLocalOnly) {
      setReferenceRetryTarget(target);
      void installAfterConsent(target, reference.terms).catch(report);
      return;
    }
    setReferenceRetryTarget(undefined);
    void apply(target);
  }

  async function installAfterConsent(target: Target, terms: string) {
    const checked = await refresh(selectedDirectory);
    if (mounted.current) setReferenceLocalOnly(false);
    if (!checked || !mounted.current) return;
    if (checked.referenceConsent?.accepted !== true || checked.referenceConsent.terms !== terms) {
      throw new Error("模型使用条款已经变化，请重新确认。");
    }
    const available = rows(checked);
    const present = installedIds(available);
    if (!checked.source || !hasPlans(available, modelQueue(target, present, checked.asrModel))) return;
    setReferenceRetryTarget(undefined);
    await apply(target, false, checked);
  }

  async function saveReferenceChoice(agreed: boolean) {
    if (!referenceLocked || !reference?.terms || enablingReference || consentPending.current) return;
    consentPending.current = true;
    setEnablingReference(true);
    setError("");
    try {
      const next = await request(agreed ? "accept-reference" : "dismiss-reference", reference.terms);
      const receipt = next.referenceConsent;
      if (receipt?.terms !== reference.terms || (agreed ? receipt.accepted !== true :
        receipt.dismissed !== true || receipt.accepted !== false)) {
        throw new Error(agreed ? "未能保存参考用途确认，请重试。" : "未能保存这次选择，请重试。");
      }
      if (!mounted.current) return;
      dismissReference();
      setState(next);
      if (agreed) {
        setReferenceLocalOnly(true);
        setSource(selectedDirectory);
        if (!ref.current?.open) ref.current?.showModal();
      }
      // No catalog fetch and no download until an install button is clicked.
    } catch (e) {
      if (mounted.current) report(e);
    } finally {
      consentPending.current = false;
      if (mounted.current) setEnablingReference(false);
    }
  }

  async function retryReferenceCheck() {
    if (!reference?.accepted || !referenceRetryTarget || disabled) { await refresh(); return; }
    try { await installAfterConsent(referenceRetryTarget, reference.terms); }
    catch (e) { if (mounted.current) report(e); }
  }

  async function apply(target: Target, remove = false, checked?: State) {
    if (running || choosing || (!checked && disabled)) return;
    const initial = checked ?? state;
    const initialItems = checked ? rows(checked) : items;
    const initialInstalled = checked ? installedIds(initialItems) : installed;
    const allInstalled = setupModels(initial?.asrModel).every(id => initialInstalled.includes(id));
    const queue: Id[] = remove && target !== "all" ? [target] : modelQueue(target, initialInstalled, initial?.asrModel);
    const input = initial?.source;
    if (!remove && !speechReady(initialInstalled, initial?.asrModel)) pendingResume.current = true;
    let latest = initial;
    let changed = false;
    setError("");
    setNotice("");
    setPlan(undefined);
    setConfirm(undefined);
    setPaused(undefined);
    setRetryReferenceInstall(false);
    function merge(snapshot: State) {
      setState(old => old && ({ ...old, asrModel: snapshot.asrModel, models: old.models.map(item => {
        const local = snapshot.models.find(row => row.id === item.id);
        // Local status has no download plan; a partial install must not discard the signed catalog.
        return { ...item, ...local, available: local?.available ?? item.available };
      }) }));
    }
    function resume(snapshot: State) {
      if (!remove && !snapshot.override && mounted.current && pendingResume.current &&
        speechReady(snapshot.models.filter(item => item.installed).map(item => item.id), snapshot.asrModel)) {
        pendingResume.current = false;
        ready.current?.();
      }
    }
    try {
      if (target === "all" && !allInstalled && input && !input.startsWith("/")) {
        setBatch(queue);
        let active = true;
        let polling = false;
        const timer = window.setInterval(async () => {
          if (polling) return;
          polling = true;
          try {
            const snapshot = await request("list");
            if (active) { merge(snapshot); resume(snapshot); }
          } catch { /* The batch request reports persistent failures. */ }
          finally { polling = false; }
        }, 350);
        try {
          const snapshot = await request("setup", "", input);
          merge(snapshot);
          resume(snapshot);
          setNotice("所有模型已就绪");
        } catch (e) {
          if ((e as { code?: string })?.code === "COMPONENT_PAUSED") setPaused("all");
          throw e;
        } finally {
          active = false;
          window.clearInterval(timer);
          changed = true;
          try {
            const snapshot = await request("list");
            merge(snapshot);
            resume(snapshot);
          } catch { /* Keep the original batch error. */ }
        }
        return;
      }
      for (const [index, id] of queue.entries()) {
        setBusy(id);
        setQueued(queue.slice(index + 1));
        const item = initialItems.find(i => i.id === id)!;
        const op = remove ? "remove" : !item.installed ? "install"
          : item.version === item.available?.version ? "repair" : "update";
        let active = true;
        let polling = false;
        const timer = window.setInterval(async () => {
          if (polling) return;
          polling = true;
          try {
            const snapshot = await request("list");
            if (active) merge(snapshot);
          } catch { /* The install request reports persistent failures. */ }
          finally { polling = false; }
        }, 350);
        try {
          latest = await request(op, id, input);
          changed = true;
          merge(latest);
          resume(latest);
        } catch (e) {
          if ((e as { code?: string })?.code === "COMPONENT_PAUSED") setPaused(target);
          throw e;
        } finally {
          active = false;
          window.clearInterval(timer);
        }
      }
      if (target === "all") setNotice(allInstalled ? "模型已校验并修复" : "所有模型已就绪");
      if (latest) resume(latest);
    } catch (e) {
      if (target === "all" && initial?.referenceConsent?.accepted && (e as { code?: string })?.code !== "COMPONENT_PAUSED") {
        setRetryReferenceInstall(true);
      }
      report(e);
    } finally {
      if (changed) {
        window.dispatchEvent(new Event("podcast-components-changed"));
        if ((!onReady || items.some(item => item.id === "sensevoice-coreml")) && ref.current?.open) void loadProfiles();
      }
      setQueued([]);
      setBusy(undefined);
      setBatch([]);
      setPausing(false);
    }
  }

  return <>
    <button type="button" className="component-open" onClick={() => void show()}>
      <PackageOpen size={15} aria-hidden />{onReady ? "安装语音组件" : "模型与组件"}
    </button>
    <dialog ref={ref} className="component-manager" aria-label="模型与组件"
      onClose={() => { setConfirm(undefined); setPlan(undefined); setExpanded(undefined); }}>
      <div className="component-title"><h2>模型与组件</h2>
        <button type="button" aria-label={running ? "后台继续" : "关闭"} onClick={() => ref.current?.close()}><X size={16} /></button>
      </div>
      <div className="component-summary">
        <div>
          <span role="status">{switching ? "正在切换推理后端…" : busy ? "正在处理 " + options[busy].name :
            batch.length ? (pausing ? "正在暂停…" : "正在下载和安装模型") :
            checking ? "正在核对下载来源…" :
            enablingReference ? "正在确认参考用途…" :
            notice || (complete ? "四个模型已就绪" : referenceLocked || referenceLocalOnly ? "可安装推荐模型" :
              referenceCatalogFailed ? "未能核对模型下载来源" : noSource ? "未配置组件下载源" :
              canInstall(missing) ? (offline ? "待安装 " : "待下载 ") + formatCacheBytes(amount) : "检查组件来源后重试")}</span>
        </div>
        {batch.length > 0 ? <button type="button" className="component-primary"
          disabled={pausing || !items.some(item => batch.includes(item.id) && item.progress)}
          onClick={() => {
            setPausing(true);
            void request("pause", "setup").catch(e => { setPausing(false); report(e); });
          }}>暂停全部</button> : referenceCatalogFailed ? <button type="button" className="component-primary"
          disabled={disabled} onClick={() => void retryReferenceCheck()}>重试检查</button> :
          <button type="button" className="component-primary" disabled={disabled || (!referenceLocked && !referenceLocalOnly && !canInstall(missing))}
            onClick={() => requestInstall("all")}>{paused === "all" ? "继续" : complete ? "一键修复" : retryReferenceInstall ? "重试安装" :
              reference?.configured ? "安装推荐模型" : "一键安装"}</button>}
      </div>
      {profileError && <p role="alert">{profileError}</p>}
      {onReady && <p>音频仅在本机处理。语音组件就绪后自动继续转写。</p>}
      {error && !referenceAgreement && <p role="alert">{error}</p>}
      <div className="component-list">
        {profiles && (!onReady || profiles.coremlSupported) ? <NativeProfileControl data={profiles}
          busy={running || choosing || !!plan || !!confirm} onChange={id => void loadProfiles(id)} /> :
          state?.override && <p>当前优先使用指定的语音配置。</p>}
        <div className="component-columns" aria-hidden><span>模型与工具</span><span>来源</span><span>大小</span><span>操作</span></div>
        {items.map(({ id, installed: present, version, bytes, progress, available }) => {
          const { name, icon: Icon, description } = options[id];
          const same = present && version === available?.version;
          const urls = available?.urls ?? [];
          const selected = expanded === id;
          const batching = batch.includes(id);
          const working = busy === id || (batching && !!progress);
          const mayRequest = (referenceLocked || referenceLocalOnly) && id !== "media" && !present;
          const needsOnnxSelection = id === "sensevoice" && state?.asrModel === "sensevoice-coreml" && !present;
          const blocked = needsOnnxSelection || (!mayRequest && !canInstall(modelQueue(id, installed)));
          const percent = progress?.total ? Math.min(100, Math.floor(100 * progress.received / progress.total)) : undefined;
          const phase = progress?.phase === "load" ? "加载自检" : progress?.phase === "verify" ? "校验中" :
            progress?.phase === "ready" ? "下载完成 · 等待校验" : percent === undefined ? "准备中" : (progress?.phase === "local" ? "读取 " : "下载 ") + percent + "%";
          return <div className="component-row" key={id}>
            <div className="component-name"><Icon size={18} aria-hidden />
              <div><strong>{name}</strong><small>{working ? phase : (queued.includes(id) || (batching && !present)) ? "等待安装" : present ? "已安装 · " + version : description}</small></div>
            </div>
            {urls.length || "original" in options[id] ? <button type="button" className="component-provider" aria-expanded={selected}
              aria-label={name + (urls.length ? " 下载来源 " + provider(urls[0]) : " 模型详情")} title={urls.join("\n") || undefined}
              onClick={() => setExpanded(selected ? undefined : id)}>{urls.length ? provider(urls[0]) : "模型详情"}<ChevronDown size={12} /></button>
              : <small className="component-provider">—</small>}
            <small className="component-size" title={present ? "已占用空间" : "下载大小"}>{formatCacheBytes(present ? bytes : available?.download)}</small>
            <div className="component-actions">
              {batching ? null : working ? <button type="button" onClick={() => void request("pause", id).catch(report)}>暂停</button>
                : confirm === id || plan === id ? <>
                  <button type="button" onClick={() => { setConfirm(undefined); setPlan(undefined); }}>取消</button>
                  <button type="button" disabled={disabled} onClick={() => void apply(id, confirm === id)}>
                    {confirm === id ? "移除" : same ? "修复" : "更新"}
                  </button>
                </> : <>
                  {present && <button type="button" aria-label={"移除" + name} disabled={disabled} onClick={() => { setPlan(undefined); setConfirm(id); }}><Trash2 size={14} /></button>}
                  {!available && !checking && !mayRequest ? <small>{present ? "已安装" : id === "media" ? "暂未提供" : "暂不可用"}</small> :
                    <button type="button" title={needsOnnxSelection ? "请先切换推理后端为 ONNX CPU" : blocked && available ? "运行库来源不可用" : undefined} disabled={disabled || blocked} className={present ? "" : "component-install"}
                      aria-label={present ? undefined : "安装" + name}
                      onClick={() => { setConfirm(undefined); if (present && paused !== id) setPlan(id); else requestInstall(id); }}>
                      {paused === id ? "继续" : present ? same ? "修复" : "更新" : needsOnnxSelection ? "未选用" : id === "sensevoice-coreml" && state?.asrModel !== id ? "安装（可选）" : "推荐安装"}
                    </button>}
                </>}
            </div>
            {working && <progress aria-label={name + " 安装进度"} max={100} value={percent} />}
            {selected && <div className="component-urls">
              {modelOriginal(id) && <small>预设原模型：{modelOriginal(id)}</small>}
              {urls.map(url => <code key={url}>{url}</code>)}
            </div>}
          </div>;
        })}
      </div>
      {!checking && noSource && !referenceLocked && <p>已安装的模型仍可使用。要安装或修复组件，请在「高级选项」选择已签名的离线目录或指定下载源。</p>}
      {!checking && !noSource && <p>{needsRuntime ? "首次安装模型会自动安装共用运行库。" : ""}基础 FFmpeg 已内置。</p>}
      {!checking && [...new Set(items.filter(i => i.id !== "media").map(i => i.error?.message).filter(Boolean))].map(message =>
        <p key={message} role="alert">{message}</p>)}
      <details className="component-settings">
        <summary>高级选项 · 组件来源</summary>
        <button type="button" disabled={disabled} onClick={() => void pick()}>选择目录</button>
        <button type="button" disabled={disabled} onClick={() => { selectedDirectory = ""; setSource(""); void refresh(""); }}>恢复默认</button>
        <div className="component-source">
          <input aria-label="组件源" placeholder="默认下载源" value={source} disabled={running || enablingReference}
            onChange={event => { setSource(event.target.value); setPlan(undefined); }} />
          <button type="button" disabled={disabled} onClick={() => { selectedDirectory = source.trim().startsWith("/") ? source.trim() : ""; void refresh(); }}>应用</button>
        </div>
        <p>清单来源 · {state?.source || "未配置"}</p>
      </details>
      <div className="component-bottom">
        <button type="button" disabled={disabled} onClick={() => { void refresh(); if (!onReady) void loadProfiles(); }}>重新检查</button>
        {suggest && onSubtitle && !running && <button type="button" onClick={() => { ref.current?.close(); onSubtitle(); }}>选择已有字幕</button>}
        <button type="button" onClick={() => ref.current?.close()}>{running ? "后台继续" : "完成"}</button>
      </div>
      {running && <p>关闭此窗口后会继续处理。</p>}
    </dialog>
    {referenceAgreement && <dialog ref={referenceDialog} className="component-manager component-reference-confirm"
      aria-label="模型使用协议" onCancel={event => { event.preventDefault(); void saveReferenceChoice(false); }}>
      <h2>模型使用协议</h2>
      <p>本参考版的语音识别和字级对齐模型仅供参考与学习。其他模型遵循各自的协议。</p>
      <p>也可以暂不启用，照常剪辑和导入字幕。</p>
      <details className="component-reference-sources">
        <summary>查看各模型协议与来源</summary>
        <ul>
          {([
            ["funasr-terms", "FunASR 模型协议 1.1（原文）"],
            ["sensevoice", "语音识别：SenseVoiceSmall · FunAudioLLM / Alibaba Group"],
            ["alignment", "字级对齐：fa-zh · FunASR / Alibaba Group"],
            ["vad", "语音检测：Silero VAD · Silero Team（上游标注 MIT）"],
            ["punctuation", "智能标点：CT-Transformer · FunASR（上游模型卡标注 Apache 2.0）"],
          ] as [ReferenceModelLink, string][]).map(([id, text]) => <li key={id}>
            <a href={referenceModelLinks[id]} target="_blank" rel="noopener noreferrer" onClick={event => {
              const opening = openNativeReferenceModelLink(id);
              if (!opening) return;
              event.preventDefault();
              void opening.catch(report);
            }}>{text}</a>
          </li>)}
        </ul>
      </details>
      {error && <p role="alert">{error}</p>}
      <div className="component-reference-actions">
        <button ref={referenceCancel} type="button" disabled={enablingReference}
          onClick={() => void saveReferenceChoice(false)}>暂不启用</button>
        <button type="button" className="component-primary" disabled={enablingReference}
          onClick={() => void saveReferenceChoice(true)}>同意并继续</button>
      </div>
    </dialog>}
  </>;
}
