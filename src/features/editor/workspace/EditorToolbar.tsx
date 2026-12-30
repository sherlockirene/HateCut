import TraceMode from "../../manuscript/traces/TraceMode";
import { redoShortcut, shortcut } from "../../../platform/hostCapabilities";
import { useState, type ReactNode } from "react";
import { ArrowLeft, AudioLines, Copy, FileCheck2, FileText, PanelLeft, PanelRight, Redo2, Scissors, SquareArrowOutUpRight, Undo2 } from "lucide-react";
import { AppearanceControl } from "../../../shared/theme/AppearanceControl";
import type { SourceTrack, WaveActions } from "../../../shared/multitrack";
import type { EditorPlayback } from "../../playback/useEditorPlayback";
import type { useEditorLayout } from "./EditorWorkspace";
import { CodexGuide } from "../../agent-guide/CodexGuide";
import type { GuideRecommendation } from "../../agent-guide/guideStages";

export function EditorToolbar({ saved, layout, title, subtitle, onHome, versionControl, onCopyCodex, setCodexFeedback,
  sourceTrack, waveActions, speechReview, playback, history, view, changeView, guide }: {
  saved?: string;
  layout: ReturnType<typeof useEditorLayout>;
  title: string;
  subtitle?: string;
  onHome?: (stop: () => void) => void;
  versionControl?: ReactNode;
  onCopyCodex?: () => Promise<void>;
  setCodexFeedback(message: string): void;
  sourceTrack?: SourceTrack;
  waveActions?: WaveActions;
  speechReview: boolean;
  playback: Pick<EditorPlayback, "stop" | "ready" | "download" | "hasEditedAudio">;
  history: { busy: boolean; canUndo: boolean; canRedo: boolean; undo(): void; redo(): void };
  view: "edit" | "source";
  changeView(next: "edit" | "source"): void;
  guide?: GuideRecommendation;
}) {
  const { sidebarVisible, showMarks, showReview, canReview } = layout;
  const { ready, download } = playback;
  const actions = waveActions ?? history;
  const [copyingCodex, setCopyingCodex] = useState(false);
  return (
    <header className="editor-command" aria-label="剪辑工具栏">
      <button type="button" className="editor-sidebar-toggle" aria-controls="editor-library-content"
        aria-expanded={sidebarVisible} aria-label={sidebarVisible ? "隐藏侧栏" : "显示侧栏"}
        title={sidebarVisible ? "隐藏侧栏" : "显示侧栏"} onClick={layout.toggleLibrary}>
        <PanelLeft size={17} aria-hidden />
      </button>
      <div className="editor-project">
        {onHome ? <button onClick={() => onHome(() => playback.stop())} disabled={history.busy} aria-label="返回首页" title="返回首页"><ArrowLeft size={17} /></button> : <AudioLines size={17} aria-hidden="true" />}
        <div><h1 title={title}>{title}</h1>
          {subtitle && <span>{subtitle}</span>}</div>
        {saved && <small key={saved} className="saved-check" role="status" aria-label="已保存" title={saved}>✓</small>}
      </div>
      {(!sourceTrack || waveActions) && <div className="editor-history">
        <button onClick={() => actions.undo()} disabled={actions.busy || !actions.canUndo} aria-label="撤销" title={`撤销 (${shortcut("Z")})`}><Undo2 size={16} /></button>
        <button onClick={() => actions.redo()} disabled={actions.busy || !actions.canRedo} aria-label="重做" title={`重做 (${redoShortcut()})`}><Redo2 size={16} /></button>
      </div>}
      <div className="editor-tools">
        {guide && <CodexGuide recommendation={guide} />}
        <AppearanceControl compact />
        {versionControl}
        {onCopyCodex && <button type="button" className="editor-icon codex-handoff" disabled={copyingCodex}
          aria-label="复制给 Codex" title="复制给 Codex" onClick={async () => {
            setCopyingCodex(true);
            setCodexFeedback("");
            try {
              await onCopyCodex();
              setCodexFeedback("已复制工程提示，粘贴到 Codex 即可开始。");
            } catch (failure) {
              setCodexFeedback(typeof failure === "object" && failure && "message" in failure
                ? String(failure.message) : "无法复制工程提示。");
            } finally {
              setCopyingCodex(false);
            }
          }}>
          <Copy size={16} aria-hidden />
        </button>}
        {!sourceTrack && <div className="editor-switch" role="group" aria-label="稿件视图">
          <button type="button" aria-pressed={view === "source"} aria-label="源稿" title="源稿" onClick={() => changeView("source")}><FileText size={16} aria-hidden /></button>
          <button type="button" aria-pressed={view === "edit"} aria-label="剪后稿" title="剪后稿" onClick={() => changeView("edit")}><FileCheck2 size={16} aria-hidden /></button>
        </div>}
        {sourceTrack?.sequenceOnly ? <TraceMode mode={showMarks ? layout.traceDensity : "hidden"} choose={layout.chooseTraceMode} /> :
        <button type="button" className="editor-icon" aria-pressed={showMarks} aria-label="剪辑痕迹" title="剪辑痕迹"
          onClick={layout.toggleMarks}><Scissors size={16} aria-hidden /></button>}
        {(!sourceTrack || waveActions) && <button type="button" className="editor-export" aria-label="导出 WAV" title="导出 WAV"
          onClick={waveActions ? waveActions.export : download} disabled={!ready || (waveActions ? waveActions.busy : !playback.hasEditedAudio)}>
          <SquareArrowOutUpRight size={16} aria-hidden />
        </button>}
        {canReview && <button type="button" className="editor-icon" title="核对总览"
          aria-label={speechReview ? "语音核对" : "剪辑痕迹总览"} aria-expanded={showReview} aria-controls="editor-speech-review"
          onClick={layout.toggleReview}>
          <PanelRight size={17} aria-hidden />
        </button>}
      </div>
    </header>
  );
}
