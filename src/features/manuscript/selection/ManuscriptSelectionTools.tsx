import { useEffect, useState, type ReactNode, type RefObject } from "react";
import type { SourceTrack, WaveActions } from "../../../shared/multitrack";
import type { CueAlignment, CueTarget } from "../speech/cueAlignment";
import type { TextSelection } from "./useTextSelection";
import SelectionTools from "./SelectionTools";

export function ManuscriptSelectionTools({ seconds, touchTools, selection, documentRef, dragging, sourceTrack, waveActions,
  cueAlignment, onRetryAlignment, notice, setNotice, remove, editButtons, annotations, audition, time }: {
  seconds?: number;
  touchTools?(node: HTMLDivElement | null): void;
  selection: TextSelection;
  documentRef: RefObject<HTMLDivElement | null>;
  dragging: boolean;
  sourceTrack?: SourceTrack;
  waveActions?: WaveActions;
  cueAlignment?: ReadonlyMap<string, CueAlignment>;
  onRetryAlignment?(cues: readonly CueTarget[]): Promise<void>;
  notice: string;
  setNotice(message: string): void;
  remove(): void;
  editButtons: ReactNode;
  annotations: { buttons: ReactNode; forms: ReactNode };
  audition: ReactNode;
  time(seconds: number): string;
}) {
  const { chosen, available, partialSlices, coarseSelection, risk, active, dismissSelection } = selection;
  const [more, setMore] = useState(false);
  useEffect(() => { if (!chosen.length || !touchTools) setMore(false); }, [chosen.length, touchTools]);
  const join = active?.cut?.position;
  return (
    <SelectionTools root={documentRef} anchorOffset={partialSlices[0]?.from} ids={dragging ? [] : chosen} onDismiss={dismissSelection}>
      {touchTools && <div ref={touchTools} />}
      <div className="selection-toolbar" data-more={touchTools && more ? "" : undefined} role="group" aria-label="选区工具">
        {editButtons}
        {annotations.buttons}
        {sourceTrack && (waveActions?.deleteText || waveActions?.deleteWords) && <button className="delete" onClick={remove}
          disabled={coarseSelection && !waveActions.deleteText || waveActions.busy || !available.length} title="删除所选文字和音频">删除</button>}
        {onRetryAlignment && chosen.some((id) => {
          const cue = cueAlignment?.get(id);
          return cue && cue.state !== "aligning";
        }) && <button onClick={() => {
          const targets = chosen.flatMap((id) => {
            const cue = cueAlignment?.get(id);
            return cue && cue.state !== "aligning" ? [cue] : [];
          });
          void onRetryAlignment(targets).then(() => setNotice("已提交选区对齐")).catch((failure) =>
            setNotice(typeof failure === "object" && failure && "message" in failure ? String(failure.message) : "暂时无法重试，请再试一次。"));
        }}>对齐选区</button>}
        <span className="toolbar-space" />
        {audition}
        {touchTools && <>
          {seconds !== undefined && <output>{seconds.toFixed(1)} 秒</output>}
          <button type="button" className="more-selection" aria-expanded={more} onClick={() => setMore(!more)}>更多</button>
          <button type="button" className="close-selection" aria-label="取消文字选区" onClick={dismissSelection}>✕</button>
        </>}
      </div>
      <div className="selection-status" role="status">
        {!sourceTrack?.sequenceOnly && active && <span>选区源位置 {time(active.start)}</span>}
        {coarseSelection && <span className="risk-note">{waveActions?.deleteText ? "选区只有句级时间时，仍可剪掉完整的一句。" : "选区只有句级时间，可选中整条字幕删除。"}</span>}
        {risk && <span className="risk-note">◆ {risk}</span>}
        {join !== undefined && sourceTrack && <button onClick={() => sourceTrack.play(Math.max(0, join - .35), Math.min(sourceTrack.duration, join + .35))}>
          听接点前后
        </button>}
        {notice && <span>{notice}</span>}
      </div>
      {annotations.forms}
    </SelectionTools>
  );
}
