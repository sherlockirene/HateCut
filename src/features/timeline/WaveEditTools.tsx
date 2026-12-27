import { useState } from "react";
import { ArrowLeftToLine, ArrowRightToLine } from "lucide-react";
import { trackName, type SourceTrack, type WaveActions, type WaveRange } from "../../shared/multitrack";
import { clockLabel } from "./WorkspaceTimeline";

export default function WaveEditTools({ touch, actions, source, onSetPoint }: {
  touch?: boolean;
  actions: WaveActions;
  source: SourceTrack;
  onSetPoint(point: keyof WaveRange): void;
}) {
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState<number[]>([]);
  const track = source.tracks.find((item) => item.streamIndex === source.track);
  const alternatives = source.tracks.filter((item) => item.streamIndex !== source.primary && item.streamIndex !== source.track);
  const range = actions.range;

  const valid = range && range.end > range.start;
  return <div className="wave-edit-tools">
    <div role="group" aria-label="波形选区编辑">
      <div className="wave-point-buttons">
        <button type="button" disabled={actions.busy || !source.duration} aria-keyshortcuts="I" title="设选区起点（I）"
          aria-label={touch ? "设选区起点" : undefined} onClick={() => onSetPoint("start")}>
          {touch ? "I 起点" : <><ArrowLeftToLine size={13} aria-hidden />设选区起点<kbd>I</kbd></>}
        </button>
        <button type="button" disabled={actions.busy || !source.duration} aria-keyshortcuts="O" title="设选区终点（O）"
          aria-label={touch ? "设选区终点" : undefined} onClick={() => onSetPoint("end")}>
          {touch ? "O 终点" : <><ArrowRightToLine size={13} aria-hidden />设选区终点<kbd>O</kbd></>}
        </button>
      </div>
      {touch && !range && <span>拖时间尺定位 · 双指缩放</span>}
      {touch && range && !valid && <output>{clockLabel(range.start)}</output>}
      {touch && valid && <button disabled={actions.busy} onClick={() => source.play(range.start, range.end)} aria-label="试听选段">试听</button>}
      {(!touch || valid) && <button disabled={!valid || actions.busy} onClick={actions.remove} aria-label={touch ? "删除并合拢" : undefined}>{touch ? "删除" : source.sequenceOnly ? "删除并合拢" : "波纹删除"}</button>}
      {touch && range && <button aria-label="取消选段" onClick={() => actions.select(undefined)}>取消</button>}
      {!source.sequenceOnly && <button disabled={!valid || !track || actions.busy} aria-expanded={open}
        onClick={() => { setKeep([]); setOpen(!open); }}>静音当前轨</button>}
      {touch && valid && <output>{(range.end - range.start).toFixed(2)} 秒</output>}
      {!touch && valid && <output>{clockLabel(range.start)}–{clockLabel(range.end)}</output>}
    </div>
    {open && valid && track && <fieldset>
      <legend>静音 {trackName(track)}，保留选区时长</legend>
      {alternatives.length > 0 && <p>如果合并轨也包含这段声音，请勾选要用来替换合并轨的独立轨。</p>}
      {alternatives.map((item) => <label key={item.streamIndex}>
        <input type="checkbox" checked={keep.includes(item.streamIndex)}
          onChange={(event) => setKeep(event.currentTarget.checked
            ? [...keep, item.streamIndex] : keep.filter((id) => id !== item.streamIndex))} />
        {trackName(item)}
      </label>)}
      <button disabled={actions.busy} onClick={() => {
        actions.mute(track.streamIndex, keep); setOpen(false);
      }}>{keep.length ? "静音并替换合并轨" : "仅静音当前轨"}</button>
      <button onClick={() => setOpen(false)}>取消</button>
    </fieldset>}
  </div>;
}
