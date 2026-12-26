import { useEffect, useId, useRef, useState } from "react";
import {
  chooseComponentDirectory, openNativeReferenceModelLink, readOrSelectNativeProfiles, referenceModelLinks, requestComponent as request,
  type ComponentCatalog as State, type ComponentItem as Item, type ComponentId as Id, type NativeProfiles, type ReferenceModelLink,
} from "../../platform/nativeComponents";
import { AudioLines, PackageOpen, Text, X, Cpu, ScanText, Activity, Captions, Trash2, ChevronDown } from "lucide-react";
import { formatCacheBytes } from "../projects/projectFiles";
import { asrPresentation, asrProfiles, isAsr, type AsrId } from "./asrChoices";
import { NativeProfileControl } from "./NativeProfileControl";
import { runSpeechDownload, useSpeechDownload } from "./useSpeechDownload";
import "./ComponentManager.css";

const options = {
  sensevoice: { name: "SenseVoiceSmall", icon: AudioLines, description: "转写与情绪", backend: "ONNX CPU", original: "SenseVoiceSmall · FunAudioLLM / Alibaba Group" },
  "sensevoice-coreml": { name: "Apple 芯片加速转写", icon: Cpu, description: "SenseVoiceSmall", backend: "Core ML", original: "SenseVoiceSmall · ModelScope / Alibaba Group" },
  align: { name: "字级对齐", icon: ScanText, description: "逐字时间戳", backend: "ONNX CPU", original: "FunASR fa-zh · Alibaba Group" },
  vad: { name: "语音检测", icon: Activity, description: "识别音频中的说话区间", backend: "ONNX CPU", original: "Silero VAD v6 · Silero Team" },
  punctuate: { name: "智能标点", icon: Text, description: "转写补标点", backend: "ONNX CPU", original: "CT-Transformer · FunASR / Alibaba Group" },
  runtime: { name: "推理运行库", icon: Cpu, description: "ONNX 模型共用" },
  media: { name: "完整 FFmpeg", icon: Captions, description: "扩展解码与 ffprobe" },
};
function modelOriginal(id: Id) {
  const option = options[id];
  return "original" in option ? option.original : undefined;
}
type Target = Id | "all";
type InstallIntent = { target: Target; activate?: AsrId };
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
  if (target === "all") return setupModels(asr).filter(id => !installed.includes(id));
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

function platformIssue(state?: State) {
  return state?.models.find(item => item.error?.code === "COMPONENT_PLATFORM")?.error;
}

let selectedDirectory = "";
let offlineModelDirectory = "";
let prompted = false;

export default function ComponentManager({ onReady, suggest, onSubtitle, welcomeReference }: {
  onReady?: () => void; suggest?: boolean; onSubtitle?: () => void; welcomeReference?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const asrHeading = useId();
  const referenceDialog = useRef<HTMLDialogElement>(null);
  const referenceCancel = useRef<HTMLButtonElement>(null);
  const [localState, setState] = useState<State>();
  const download = useSpeechDownload();
  const state = download?.catalog ?? localState;
  const result = download?.result;
  useEffect(() => {
    if (!result || !download) return;
    setState(download.catalog);
    setPaused(undefined);
    setError("");
    void result.then(next => {
      if (mounted.current) { setPausing(false); setState(next); }
    }, error => {
      if (!mounted.current) return;
      setPausing(false);
      if ((error as { code?: string })?.code === "COMPONENT_PAUSED") setPaused({ target: download.id === "speech" ? "all" : download.id });
      else report(error);
    });
  }, [result]);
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
  const [localBusy, setBusy] = useState<Id>();
  const busy = download ? "sensevoice" : localBusy;
  const [batch, setBatch] = useState<Id[]>([]);
  const [pausing, setPausing] = useState(false);
  const pauseRequested = useRef<Id | undefined>(undefined);
  const running = !!busy || batch.length > 0 || switching;
  const [confirm, setConfirm] = useState<Id | "speech">();
  const [checkingRemoval, setCheckingRemoval] = useState(false);
  const removalSequence = useRef(0);
  const [error, setError] = useState("");
  const [enablingReference, setEnablingReference] = useState(false);
  const [retryReferenceInstall, setRetryReferenceInstall] = useState(false);
  const [referenceAgreement, setReferenceAgreement] = useState(false);
  const [referenceLocalOnly, setReferenceLocalOnly] = useState(false);
  const welcomeProbed = useRef(false);
  const [referenceRetryTarget, setReferenceRetryTarget] = useState<InstallIntent>();
  const consentPending = useRef(false);
  const [paused, setPaused] = useState<InstallIntent>();

  const [choosing, setChoosing] = useState(false);
  const [plan, setPlan] = useState<Id>();
  const pendingResume = useRef(false);
  function resumePending(snapshot: State) {
    if (!snapshot.override && snapshot.devReuse?.ready !== false && mounted.current && pendingResume.current &&
      speechReady(installedIds(snapshot.models), snapshot.asrModel)) {
      pendingResume.current = false;
      ready.current?.();
    }
  }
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

  async function loadProfiles(id?: string, readyOnly = false, alreadyInstalled = false) {
    const ticket = ++profileSequence.current;
    if (id) { setSwitching(true); setNotice(""); }
    setProfileError("");
    try {
      const next = await readOrSelectNativeProfiles(id, readyOnly);
      if (ticket !== profileSequence.current || !mounted.current) return;
      if (readyOnly && (next.asrSelection !== id || next.asrReady !== true)) {
        throw new Error("未能确认所选转写模型已启用。");
      }
      setProfiles(next);
      if (id) {
        setState(old => old && ({ ...old, asrModel: next.current === "python" ? null :
          next.asrSelection === "apple-coreml" ? "sensevoice-coreml" : "sensevoice" }));
        if (state?.devReuse) await refresh("");
        setError("");
        setNotice(next.asrReady === false ? "请安装所选转写模型后再开始任务。" : "已启用，后续转写使用新后端");
        if (readyOnly && state && !alreadyInstalled) {
          resumePending({ ...state, asrModel: id === "apple-coreml" ? "sensevoice-coreml" : "sensevoice" });
        }
        window.dispatchEvent(new Event("podcast-components-changed"));
      }
      return next;
    } catch (failure) {
      if (ticket !== profileSequence.current || !mounted.current) return;
      const message = (failure as { message?: string })?.message || "无法核对本机推理后端，请重新检查。";
      setProfileError(alreadyInstalled ? "模型已安装，但未启用。" + message : message);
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
      if (automatic && (prompted || local.override || (local.windowsSpeech ? local.windowsSpeech.installed : local.source === "" && !selectedDirectory) || speechReady(local.models.filter(i => i.installed).map(i => i.id), local.asrModel) ||
        document.querySelector('dialog[open], [role="alertdialog"]'))) return;
      if (automatic && local.hasSpeechPreference) {
        const available = await readOrSelectNativeProfiles();
        if (!mounted.current || ref.current?.open || available.current === "python" ||
          available.profiles.some(p => !p.managed && p.id === available.current)) return;
      }
      if (suggest) prompted = true;
      setState(local);
      setProfiles(undefined);
      ref.current?.showModal();
      setError("");
      if (local.windowsSpeech) { setSource(offlineModelDirectory); return; }
      if (platformIssue(local)) return;
      void loadProfiles();
      setSource(selectedDirectory);
      if (local.referenceConsent?.configured) setReferenceLocalOnly(true);
      else if (!local.devReuse) void refresh(selectedDirectory);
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
      const dir = await chooseComponentDirectory(!!windows);
      if (dir) changeDirectory(dir);
      return dir;
    } catch (e) { report(e); } finally { setChoosing(false); }
  }
  const windows = state?.windowsSpeech;
  async function selectDevice(id: string) {
    if (running || state?.override || id === windows?.inference?.device) return;
    setSwitching(true);
    setError("");
    try {
      const next = await request("select", id);
      if (mounted.current) setState(next);
    } catch (e) { report(e); }
    finally { setSwitching(false); }
  }
  function changeDirectory(dir: string) {
    setSource(dir);
    if (windows) {
      offlineModelDirectory = dir;
      setConfirm(undefined);
      setPlan(undefined);
      setError("");
      setPaused(undefined);
    } else { selectedDirectory = dir; void refresh(dir); }
  }
  const unavailable = platformIssue(state);
  async function manageWindows(op: "setup" | "install" | "repair" | "remove", id: Id | "speech" = "speech") {
    if (running || !state) return;
    setConfirm(undefined);
    setPlan(undefined);
    setPaused(undefined);
    setError("");
    try {
      const next = await runSpeechDownload(op, state, id, offlineModelDirectory);
      if (!mounted.current || !next) return;
      setState(next);
      if ((id === "speech" || !state.windowsSpeech?.installed) && op !== "remove" && next.windowsSpeech?.installed && ready.current && !next.override) {
        ref.current?.close();
        ready.current();
      }
    } catch (e) {
      if (!mounted.current) return;
      if ((e as { code?: string })?.code === "COMPONENT_PAUSED") setPaused({ target: id === "speech" ? "all" : id });
      else report(e);
    }
  }
  const progress = windows?.progress;
  const taskLabel = download && download.op !== "remove" ? "查看下载进度" +
    (progress?.total ? " " + Math.min(100, Math.floor(100 * progress.received / progress.total)) + "%" : "") : undefined;
  const items = state?.windowsSpeech ? state.models : rows(state);
  const installed = installedIds(items);
  const missing = modelQueue("all", installed, state?.asrModel);
  const complete = missing.length === 0;
  const required = setupModels(state?.asrModel);
  const sharedReady = (["runtime", "align", "vad"] as const).every(id => installed.includes(id));
  const needsModelRepair = (item: Item) => item.needsRepair || (item.installed && item.id === "sensevoice-coreml" &&
    sharedReady && profiles?.coremlSupported && !profiles.override && !profiles.profiles?.some(profile => profile.id === "apple-coreml"));
  const advanced = profiles && (profiles.override || profiles.fallback || profiles.python?.available ||
    profiles.python?.detected || profiles.profiles?.some(profile => !profile.managed && profile.id !== "apple-coreml"));
  const requiredRepair = items.some(item => required.includes(item.id) && needsModelRepair(item));
  const canInstall = (ids: Id[]) => hasPlans(items, ids);
  const amount = items.reduce((sum, item) => sum + (missing.includes(item.id) ? item.available?.download ?? 0 : 0), 0);
  const disabled = running || choosing || checking || checkingRemoval || enablingReference;
  const needsRuntime = !windows && !installed.includes("runtime");
  const offline = windows ? Boolean(offlineModelDirectory) : state?.source?.startsWith("/");
  const noSource = !windows && state?.source === "";
  const borrowed = state?.devReuse;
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

  function requestInstall(target: Target, activate?: AsrId) {
    if (disabled || borrowed) return;
    if (referenceLocked && target !== "media") {
      setError("");
      setReferenceAgreement(true);
      return;
    }
    if (reference?.accepted && referenceLocalOnly) {
      const intent = { target, activate };
      setReferenceRetryTarget(intent);
      void installAfterConsent(intent, reference.terms).catch(report);
      return;
    }
    setReferenceRetryTarget(undefined);
    void apply(target, false, undefined, activate);
  }

  async function installAfterConsent({ target, activate }: InstallIntent, terms: string) {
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
    await apply(target, false, checked, activate);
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

  function mergeLocal(snapshot: State) {
    setState(old => old && ({ ...old, asrModel: snapshot.asrModel, removalBusy: snapshot.removalBusy,
      models: old.models.map(item => {
        const local = snapshot.models.find(row => row.id === item.id);
        // Preserve signed download plans when receiving local progress or lock status.
        return { ...item, ...local, available: local?.available ?? item.available };
      }),
    }));
  }

  async function previewRemoval(id: Id) {
    if (disabled || state?.removalBusy || items.some(row => row.id === id && row.removeBlocked)) return;
    const token = ++removalSequence.current;
    setCheckingRemoval(true);
    setError("");
    setPlan(undefined);
    setConfirm(undefined);
    try {
      const snapshot = await request("list");
      if (!mounted.current || token !== removalSequence.current || !ref.current?.open) return;
      mergeLocal(snapshot);
      const row = snapshot.models.find(item => item.id === id);
      if (row?.installed && !row.removeBlocked && !snapshot.removalBusy) setConfirm(id);
    } catch (e) {
      if (mounted.current && token === removalSequence.current) report(e);
    } finally {
      if (token === removalSequence.current) setCheckingRemoval(false);
    }
  }

  async function apply(target: Target, remove = false, checked?: State, activate?: AsrId) {
    if (running || choosing || (!checked && disabled)) return;
    if (windows && target !== "all") {
      const model = items.find(item => item.id === target);
      const op = remove ? "remove" : model?.installed ? "repair" : "install";
      if (model?.actions?.includes(op)) await manageWindows(op, target);
      return;
    }
    const initial = checked ?? state;
    const initialItems = checked ? rows(checked) : items;
    const initialInstalled = checked ? installedIds(initialItems) : installed;
    const allInstalled = setupModels(initial?.asrModel).every(id => initialInstalled.includes(id));
    const selected = initialItems.find(item => item.id === target);
    if (remove && (target === "all" || initial?.removalBusy || !selected?.installed || selected.removeBlocked)) return;
    const queue: Id[] = target !== "all" && (remove || selected?.installed) ? [target] :
      modelQueue(target, initialInstalled, initial?.asrModel);
    if (!queue.length) return;
    const input = initial?.source;
    if (!remove && !speechReady(initialInstalled, initial?.asrModel)) pendingResume.current = true;
    let latest = initial;
    let changed = false;
    let activated = false;
    pauseRequested.current = undefined;
    setError("");
    setProfileError("");
    setNotice("");
    setPlan(undefined);
    setConfirm(undefined);
    setPaused(undefined);
    setRetryReferenceInstall(false);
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
            if (active) { mergeLocal(snapshot); resumePending(snapshot); }
          } catch { /* The batch request reports persistent failures. */ }
          finally { polling = false; }
        }, 350);
        try {
          const snapshot = await request("setup", "", input);
          mergeLocal(snapshot);
          resumePending(snapshot);
          setNotice("所有模型已就绪");
        } catch (e) {
          if ((e as { code?: string })?.code === "COMPONENT_PAUSED") setPaused({ target: "all" });
          throw e;
        } finally {
          active = false;
          window.clearInterval(timer);
          changed = true;
          try {
            const snapshot = await request("list");
            mergeLocal(snapshot);
            resumePending(snapshot);
          } catch { /* Keep the original batch error. */ }
        }
        return;
      }
      for (const [index, id] of queue.entries()) {
        setBusy(id);
        setQueued(queue.slice(index + 1));
        const item = initialItems.find(i => i.id === id)!;
        const op = remove ? "remove" : !item.installed ? "install"
          : (needsModelRepair(item) || item.version === item.available?.version) ? "repair" : "update";
        let active = true;
        let polling = false;
        const timer = window.setInterval(async () => {
          if (polling) return;
          polling = true;
          try {
            const snapshot = await request("list");
            if (active) mergeLocal(snapshot);
          } catch { /* The install request reports persistent failures. */ }
          finally { polling = false; }
        }, 350);
        try {
          latest = await request(op, id, input);
          changed = true;
          mergeLocal(latest);
          if (!activate && !remove) resumePending(latest);
        } catch (e) {
          if ((e as { code?: string })?.code === "COMPONENT_PAUSED") setPaused({ target, activate });
          throw e;
        } finally {
          active = false;
          window.clearInterval(timer);
        }
      }
      if (activate) {
        if (pauseRequested.current === activate) {
          setNotice("模型已安装，尚未启用。");
        } else {
          const next = await loadProfiles(asrProfiles[activate], true, true);
          activated = !!next;
          if (next && latest) resumePending({ ...latest, asrModel: activate });
        }
      } else {
        if (target === "all") setNotice("推荐组件已安装");
        if (latest && !remove) resumePending(latest);
      }
    } catch (e) {
      if (target === "all" && initial?.referenceConsent?.accepted && (e as { code?: string })?.code !== "COMPONENT_PAUSED") {
        setRetryReferenceInstall(true);
      }
      report(e);
      if (remove) {
        try { mergeLocal(await request("list")); } catch { /* Keep the original removal error. */ }
      }
    } finally {
      if (changed) {
        if (!activated) window.dispatchEvent(new Event("podcast-components-changed"));
        if ((!activate || pauseRequested.current === activate) && ref.current?.open) void loadProfiles();
      }
      setQueued([]);
      setBusy(undefined);
      setBatch([]);
      setPausing(false);
    }
  }

  function renderRow(item: Item) {
    const { id, installed: present, version, bytes, progress, available } = item;
    const pendingRepair = needsModelRepair(item);
    const removalReason = state?.removalBusy || item.removeBlocked ||
      (windows && !item.actions?.includes("remove") ? item.actionBlocked || "不可单独移除" : undefined);
    const row = options[id];
    const { name, icon: Icon, description } = row;
    const asr = !windows && isAsr(id) ? asrPresentation({ ...item, id, needsRepair: pendingRepair },
      state?.asrModel, profiles) : undefined;
    const asrId = isAsr(id) ? id : undefined;
    const readyToEnable = !state?.override && profiles?.override !== true &&
      ((!borrowed && id !== "sensevoice-coreml") || sharedReady);
    const installingToEnable = asrId && !present && readyToEnable && asr?.action === "安装并启用";
    const resumeIntent = paused?.target === id ? paused : undefined;
    const same = present && version === available?.version;
    const localModels = windows && offline;
    const urls = localModels ? [] : available?.urls ?? [];
    const selected = expanded === id;
    const batching = batch.includes(id);
    const working = !windows && ((!switching && busy === id) || (batching && !!progress));
    const mayRequest = (referenceLocked || referenceLocalOnly) && id !== "media" && !present;
    const repairNeedsRuntime = present && needsRuntime && modelQueue(id, installed)[0] === "runtime" && id !== "runtime";
    const blocked = windows ? !item.actions?.includes(present ? "repair" : "install") :
      repairNeedsRuntime || (!mayRequest && !canInstall(modelQueue(id, installed)));
    const percent = progress?.total ? Math.min(100, Math.floor(100 * progress.received / progress.total)) : undefined;
    const phase = progress?.phase === "load" ? "加载自检" : progress?.phase === "verify" ? "校验中" :
      progress?.phase === "ready" ? "下载完成 · 等待校验" : percent === undefined ? "准备中" : (progress?.phase === "local" ? "读取 " : "下载 ") + percent + "%";
    return <div className="component-row" key={id}>
      <div className="component-name"><Icon size={18} aria-hidden />
        <div><strong>{name}</strong>{"backend" in row && <span className="component-backend">{windows?.inference && !state?.override &&
          (id === "sensevoice" || id === "align") ? "ONNX" : row.backend}</span>}
          <small>{item.borrowed ? (asr?.state === "在用" ? "在用 · " : "") + "已复用 · 正式版" :
            borrowed && id !== "media" ? "未能复用" : working ? phase : (queued.includes(id) || (batching && !present)) ? "等待安装" : pendingRepair ? "需要校验修复" :
            windows ? (present ? "已安装" + (version ? " · " + version : "") : description) :
            asr ? asr.state + (present && version ? " · " + version : "") : present ? "已安装 · " + (version ?? "") : description}</small>
          {present && item.removeBlocked && !state?.removalBusy && <small>{item.removeBlocked}</small>}
        </div>
      </div>
      {urls.length || "original" in options[id] ? <button type="button" className="component-provider" aria-expanded={selected}
        aria-label={name + (urls.length ? " 下载来源 " + provider(urls[0]) : " 模型详情")} title={urls.join("\n") || undefined}
        onClick={() => setExpanded(selected ? undefined : id)}>{localModels ? "离线目录" : urls.length ? provider(urls[0]) : "模型详情"}<ChevronDown size={12} /></button>
        : <small className="component-provider">—</small>}
      <small className="component-size" title={item.borrowed ? "正式版已有文件，开发版不重复占用空间" : present ? "已占用空间" : localModels ? "模型大小" : "下载大小"}>{formatCacheBytes(present ? bytes : localModels ? available?.bytes : available?.download)}</small>
      <div className="component-actions">
        {windows && !item.actions?.length ? <small>{item.actionBlocked ?? "随语音组件管理"}</small> : borrowed ? (item.borrowed && asr?.action === "启用" && asrId ?
          <button type="button" disabled={disabled || !profiles || !readyToEnable}
            onClick={() => void loadProfiles(asrProfiles[asrId], true)}>启用</button> :
          item.borrowed ? <small>只读</small> : null) : batching ? null : working ? <button type="button" onClick={() => {
          pauseRequested.current = id; void request("pause", id).catch(report);
        }}>暂停</button>
          : confirm === id || plan === id ? <>
            <button type="button" onClick={() => { setConfirm(undefined); setPlan(undefined); }}>取消</button>
            <button type="button" disabled={disabled || (confirm === id ? !!removalReason : blocked)}
              className={installingToEnable ? "component-primary component-install" : undefined}
              onClick={() => installingToEnable && confirm !== id ? requestInstall(id, asrId) : void apply(id, confirm === id)}>
              {confirm === id ? "确认移除" : installingToEnable ? "安装并启用" : pendingRepair || same ? "校验并修复" : "更新"}
            </button>
          </> : <>
            {present && <span title={removalReason || undefined}>
              <button type="button" aria-label={"移除" + name} disabled={disabled || !!removalReason}
                onClick={() => void previewRemoval(id)}><Trash2 size={14} /></button>
            </span>}
            {asr?.action === "启用" && asrId && <button type="button"
              disabled={disabled || !profiles || !readyToEnable || !!state?.removalBusy}
              title={!readyToEnable ? "请先完成共用语音组件的安装" : "仅用于后续转写"}
              onClick={() => { setPlan(undefined); setConfirm(undefined); void loadProfiles(asrProfiles[asrId], true); }}>启用</button>}
            {!available && !checking && !mayRequest ? (!present &&
              <small>{id === "media" ? "暂未提供" : "暂不可用"}</small>) :
              <button type="button" title={repairNeedsRuntime ? "请先安装共用运行库" :
                id === "sensevoice-coreml" && !readyToEnable ? "启用需先安装共用运行库、字级对齐和语音检测" : undefined}
                disabled={disabled || blocked} className={present ? undefined : "component-primary component-install"}
                aria-label={present ? undefined : (installingToEnable ? "安装并启用" : "安装") + name}
                onClick={() => {
                  setConfirm(undefined);
                  if (resumeIntent) requestInstall(id, resumeIntent.activate);
                  else if (present || installingToEnable) setPlan(id);
                  else requestInstall(id);
                }}>
                {resumeIntent ? "继续" : present ? pendingRepair ? "修复" : same ? "校验" : "更新" :
                  pendingRepair ? "重新安装" : installingToEnable ? "安装并启用" : asr ? "安装" : "推荐安装"}
              </button>}
          </>}
      </div>
      {confirm === id && (!windows || item.actions?.includes("remove")) && <small className="component-action-note">
        仅移除「{name}」，不会删除项目、录音或其他模型。
        {windows && (id === "sensevoice" || id === "align") && "重新安装前无法自动转写。"}
      </small>}
      {plan === id && installingToEnable && <small className="component-action-note">
        安装并通过校验后启用，只影响后续转写。原模型不会被移除。
      </small>}
      {plan === id && present && (pendingRepair || same) && <small className="component-action-note">
        {localModels ? "校验本地文件，仅从离线目录补齐损坏的文件。" : "校验本地文件，仅在损坏时重新下载此组件。"}
      </small>}
      {working && <progress aria-label={name + " 安装进度"} max={100} value={percent} />}
      {selected && <div className="component-urls">
        {modelOriginal(id) && <small>预设原模型：{modelOriginal(id)}</small>}
        {localModels && <code>{offlineModelDirectory}</code>}
        {urls.map(url => <code key={url}>{url}</code>)}
      </div>}
    </div>;
  }

  return <>
    <button type="button" className="component-open" data-downloading={taskLabel ? "true" : undefined} title={taskLabel ?? (onReady ? "安装语音组件" : "模型与组件")} onClick={() => void show()}>
      <PackageOpen size={15} aria-hidden />{taskLabel ?? (onReady ? "安装语音组件" : "模型与组件")}
    </button>
    <dialog ref={ref} className="component-manager" aria-label="模型与组件"
      onClose={() => {
        ++removalSequence.current;
        setCheckingRemoval(false); setConfirm(undefined); setPlan(undefined); setExpanded(undefined);
      }}>
      <div className="component-title"><h2>模型与组件</h2>
        <button type="button" aria-label={running ? "后台继续" : "关闭"} onClick={() => ref.current?.close()}><X size={16} /></button>
      </div>
      {unavailable ? <>
        <p role="status">{unavailable.message}</p>
        <p>将 ffmpeg.exe 和 ffprobe.exe 一起放入程序旁的 PodcastMedia 文件夹，或将它们所在的目录加入 PATH。</p>
        <p>{state?.override ? "已指定本地语音配置。" : "可导入已有字幕，或使用自定义语音配置进行转写。"}</p>
      </> : <>
      <div className="component-summary">
        <div>
          <span role="status">{windows ? (
            download ? download.op === "remove" ? "正在移除模型…" : progress?.phase === "load" ? "加载自检" :
              progress?.phase === "verify" ? "校验中" : offline ? "正在读取离线模型" : "正在下载和安装模型" :
            paused ? "已暂停" : windows.installed ? "语音模型已安装" : windows.needsRepair ? "有组件需要校验修复" :
            offline ? "已选择离线模型目录" : "待下载 " + formatCacheBytes(windows.download)
          ) : switching ? "正在切换推理后端…" : busy ? "正在处理 " + options[busy].name :
            batch.length ? (pausing ? "正在暂停…" : "正在下载和安装模型") :
            checking ? "正在核对下载来源…" :
            enablingReference ? "正在确认参考用途…" :
            notice || (borrowed ? borrowed.ready ? "已复用正式版模型 · 只读" : "需要检查正式版模型" :
              complete ? requiredRepair ? "有组件需要校验修复" : "当前语音组件已就绪" :
              referenceLocked || referenceLocalOnly ? "可安装推荐模型" :
              referenceCatalogFailed ? "未能核对模型下载来源" : noSource ? "未配置组件下载源" :
              canInstall(missing) ? (offline ? "待安装 " : "待下载 ") + formatCacheBytes(amount) : "检查组件来源后重试")}</span>
        </div>
        {batch.length > 0 || (download && download.op !== "remove") ? <button type="button" className="component-primary"
          disabled={pausing || (windows ? !progress || progress.phase === "load" : !items.some(item => batch.includes(item.id) && item.progress))}
          onClick={() => {
            setPausing(true);
            void request("pause", "setup").catch(e => { setPausing(false); report(e); });
          }}>暂停全部</button> : windows ? <>
          {!state?.override && <button type="button" className="component-primary" disabled={disabled}
            onClick={() => {
              if (paused && paused.target !== "all") requestInstall(paused.target);
              else void manageWindows(windows.installed || windows.needsRepair ? "repair" : "setup");
            }}>
            {paused ? "继续" : windows.installed || windows.needsRepair ? "校验并修复" : offline ? "离线安装" : "下载并安装"}</button>}
          {(windows.installed || windows.needsRepair) && <button type="button" disabled={disabled}
            onClick={() => confirm === "speech" ? void manageWindows("remove") : setConfirm("speech")}>
            {confirm === "speech" ? "确认移除" : "移除模型"}</button>}
        </> : referenceCatalogFailed ? <button type="button" className="component-primary"
          disabled={disabled} onClick={() => void retryReferenceCheck()}>重试检查</button> :
          !borrowed && (!complete || referenceLocked) && <button type="button" className="component-primary"
            disabled={disabled || (!referenceLocked && !referenceLocalOnly && !canInstall(missing))}
            onClick={() => requestInstall("all")}>{paused?.target === "all" ? "继续" : retryReferenceInstall ? "重试安装" :
              reference?.configured ? "安装推荐模型" : "一键安装"}</button>}
      </div>
      {windows && <>
        {download && progress && <progress aria-label="模型下载进度" value={progress.received} max={progress.total} />}
        <p>转写与字级对齐可分别管理，两项装齐后即可转写。语音检测和智能标点为可选项。{state?.override && "当前使用自定义配置，安装程序不会覆盖它。"}</p>
        {confirm === "speech" && <p>移除全部受管语音模型，保留工程、录音和文稿。
          <button type="button" onClick={() => setConfirm(undefined)}>取消</button></p>}
      </>}
      {borrowed && <p role={borrowed.issue ? "alert" : undefined}>{borrowed.issue ??
        "开发版直接使用正式版的已校验模型，不复制或下载。安装、修复和移除请在正式版进行。"}</p>}
      {profileError && <p role="alert">{profileError}</p>}
      {onReady && <p>音频仅在本机处理。语音组件就绪后自动继续转写。</p>}
      {error && !referenceAgreement && <p role="alert">{error}</p>}
      {state?.removalBusy && <p>{state.removalBusy} 完成后可重新检查。</p>}
      {windows?.inference && !state?.override && <NativeProfileControl data={{ profiles: [] }}
        inference={windows.inference} busy={disabled || !!confirm || !!plan} onChange={id => void selectDevice(id)} />}
      <div className="component-list">
        <div className="component-columns" aria-hidden><span>模型与工具</span><span>来源</span><span>大小</span><span>操作</span></div>
        <section className="component-asr" aria-labelledby={asrHeading}>
          <h3 id={asrHeading}>语音识别 / 转写</h3>
          {state?.override ? <p>当前正在使用指定的语音配置。</p> :
            profiles?.current === "python" && <p>当前使用本机 Python 语音配置。</p>}
          {items.filter(item => isAsr(item.id)).map(renderRow)}
        </section>
        {items.filter(item => !isAsr(item.id)).map(renderRow)}
      </div>
      {!borrowed && !checking && noSource && !referenceLocked && <p>已安装的模型仍可使用。要安装或修复组件，请在「高级选项」选择已签名的离线目录或指定下载源。</p>}
      {!checking && !noSource && <p>{needsRuntime ? "首次安装模型会自动安装共用运行库。" : ""}基础 FFmpeg 已内置。</p>}
      {!checking && [...new Set(items.filter(i => i.id !== "media").map(i => i.error?.message).filter(Boolean))].map(message =>
        <p key={message} role="alert">{message}</p>)}
      {!borrowed && <details className="component-settings">
        <summary>高级选项 · 组件来源</summary>
        {!windows && advanced && profiles && <NativeProfileControl data={profiles} busy={disabled || !!plan || !!confirm}
          onChange={id => void loadProfiles(id)} advanced />}
        <button type="button" disabled={disabled} onClick={() => void pick()}>选择目录</button>
        <button type="button" disabled={disabled} onClick={() => changeDirectory("")}>恢复默认</button>
        {windows ? <p>{offlineModelDirectory ? "离线目录 · " + offlineModelDirectory : "默认下载源"}。离线安装仅使用本机模型文件，校验失败不会切换到在线下载。</p> : <>
        <div className="component-source">
          <input aria-label="组件源" placeholder="默认下载源" value={source} disabled={running || enablingReference}
            onChange={event => { setSource(event.target.value); setPlan(undefined); }} />
          <button type="button" disabled={disabled} onClick={() => { selectedDirectory = source.trim().startsWith("/") ? source.trim() : ""; void refresh(); }}>应用</button>
        </div>
        <p>清单来源 · {state?.source || "未配置"}</p>
        </>}
      </details>}
      </>}
      <div className="component-bottom">
        {!unavailable && <button type="button" disabled={disabled} onClick={() => {
          if (windows) void request("list").then(setState).catch(report);
          else { void refresh(borrowed ? "" : undefined); void loadProfiles(); }
        }}>重新检查</button>}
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
