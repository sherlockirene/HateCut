import { useId, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronLeft, ChevronRight, Clipboard } from "lucide-react";
import { guideSkillName, writeGuidePrompt } from "../../platform/nativeEditorHandoff";
import { guideDefaultPage, guidePageFor, type GuidePage, type GuideRecommendation } from "./guideStages";
import "./CodexGuide.css";

const order: GuidePage[] = ["recording", "progress", "manuscript", "outline"];

export function CodexGuide({ recommendation, disabled }: { recommendation: GuideRecommendation; disabled?: boolean }) {
  const [index, setIndex] = useState<number>();
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const copyRequest = useRef(0);
  const id = useId();
  const selected = index ?? order.indexOf(guideDefaultPage(recommendation));
  const key = order[selected];
  const page = guidePageFor(recommendation, key);
  const [skill, setSkill] = useState<string>();
  useLayoutEffect(() => {
    if (!open) return;
    let active = true;
    void guideSkillName().then(name => {
      if (active) setSkill(name);
    }, () => {
      if (active) setSkill("");
    });
    return () => { active = false; };
  }, [open]);
  const prompt = !page.copyable ? page.text : skill ? page.text.replace("$podcast-edit", skill)
    : skill === "" ? "无法确认 Codex 集成版本，请重新打开指南。" : "正在检查 Codex 集成…";

  function flip(next?: number) {
    ++copyRequest.current;
    setIndex(next);
    setStatus("");
  }
  function position() {
    const anchor = button.current?.getBoundingClientRect();
    const node = panel.current;
    if (!anchor || !node) return;
    const width = Math.min(348, window.innerWidth - 24);
    node.style.left = Math.min(window.innerWidth - width - 12, Math.max(12, anchor.right - width)) + "px";
    node.style.top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 96)) + "px";
    node.style.maxHeight = Math.max(86, window.innerHeight - anchor.bottom - 20) + "px";
  }
  useLayoutEffect(() => {
    if (!open) return;
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [open]);
  useLayoutEffect(() => {
    if (disabled && panel.current?.matches(":popover-open")) panel.current.hidePopover();
  }, [disabled]);

  async function copy() {
    const request = ++copyRequest.current;
    try {
      await writeGuidePrompt(prompt);
      if (request === copyRequest.current) setStatus("已复制");
    } catch {
      if (request === copyRequest.current) setStatus("复制失败");
    }
  }
  return <div className="codex-guide">
    <button ref={button} type="button" disabled={disabled} className="codex-guide-trigger" popoverTarget={id}
      aria-label="Codex 指南" aria-haspopup="dialog" aria-expanded={open} title="Codex 指南">
      <BookOpen size={16} strokeWidth={2.15} fill="none" stroke={"url(#" + id + "-ink)"} aria-hidden>
        <defs><linearGradient id={id + "-ink"} x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="var(--accent-text)" />
          <stop offset="56%" stopColor="var(--spoken-ink)" />
          <stop offset="100%" stopColor="var(--ruby-11)" />
        </linearGradient></defs>
      </BookOpen>
    </button>
    <div id={id} ref={panel} role={open ? "dialog" : undefined} aria-labelledby={id + "-title"} popover="auto" className="codex-guide-card content-popover" tabIndex={-1}
      onBeforeToggle={event => {
        if (event.newState === "open") position();
        else if (event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)) {
          button.current?.focus({ preventScroll: true });
        }
      }}
      onToggle={event => {
        const nowOpen = event.newState === "open";
        setOpen(nowOpen);
        if (nowOpen) panel.current?.focus({ preventScroll: true });
        else flip();
      }}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.stopPropagation();
        event.preventDefault();
        const next = Math.max(0, Math.min(order.length - 1, selected + (event.key === "ArrowLeft" ? -1 : 1)));
        if (next !== selected) flip(next);
      }}>
      <header className="codex-guide-heading">
        <h2 id={id + "-title"}>Codex 指南</h2>
        <p className="codex-guide-stage" aria-live="polite">阶段：{page.stage}</p>
      </header>
      <p className="codex-guide-prompt" aria-live="polite">{prompt}</p>
      <div className="codex-guide-bottom">
        <nav aria-label="切换阶段">
          <button type="button" className="codex-guide-icon" aria-label="上一阶段" disabled={selected === 0}
            onClick={() => flip(selected - 1)}><ChevronLeft size={16} aria-hidden /></button>
          <button type="button" className="codex-guide-icon" aria-label="下一阶段" disabled={selected === order.length - 1}
            onClick={() => flip(selected + 1)}><ChevronRight size={16} aria-hidden /></button>
        </nav>
        {page.copyable && skill && <button type="button" className="codex-guide-copy" onClick={() => void copy()}>
          {status === "已复制" ? <Check size={14} aria-hidden /> : <Clipboard size={14} aria-hidden />}{status || "复制"}
        </button>}
      </div>
      <span className="codex-guide-sr" role="status">{status}</span>
    </div>
  </div>;
}
