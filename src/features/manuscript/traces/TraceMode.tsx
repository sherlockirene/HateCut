import { Check, EyeOff, ListMinus, MoreHorizontal } from "lucide-react";
import { useId, useRef } from "react";
import "./TraceMode.css";

const modes = {
  compact: { icon: MoreHorizontal, title: "简洁", detail: "点开省略号，试听或恢复删段" },
  full: { icon: ListMinus, title: "完整", detail: "显示删除文字和剪口手柄" },
  hidden: { icon: EyeOff, title: "隐藏", detail: "只阅读剪后正文" },
};
type Mode = keyof typeof modes;

export default function TraceMode({ mode, choose }: { mode: Mode; choose(mode: Mode): void }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const Icon = modes[mode].icon;
  return <>
    <button type="button" className="editor-icon" popoverTarget={id} aria-pressed={mode !== "hidden"}
      aria-label="剪辑痕迹" title={"剪辑痕迹 · " + modes[mode].title}
      onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (panel.current) {
          panel.current.style.top = bounds.bottom + 6 + "px";
          panel.current.style.right = Math.max(8, innerWidth - bounds.right) + "px";
        }
      }}><Icon size={16} aria-hidden /></button>
    <div id={id} ref={panel} popover="auto" className="content-popover trace-mode" role="group" aria-label="剪辑痕迹显示">
      {(Object.keys(modes) as Mode[]).map(key => {
        const { icon: Symbol, title, detail } = modes[key];
        return <button key={key} type="button" aria-pressed={mode === key} aria-label={title}
          onClick={() => { panel.current?.hidePopover(); choose(key); }}>
          <Symbol size={16} aria-hidden />
          <span>{title}<small>{detail}</small></span>
          {mode === key && <Check size={15} aria-hidden />}
        </button>;
      })}
    </div>
  </>;
}
