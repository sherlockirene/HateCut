import { useEffect, useRef, useState } from "react";
import { CliActivityIndicator } from "../editor/activity/CliActivityIndicator";

export type IntakeNotice = { detail?: string; stage?: string; ticket?: string; opened?: boolean; id: string; codex: boolean; working: boolean; message: string };

export function AgentIntakeFeedback({ notice, report }: {
  notice: IntakeNotice;
  report?: (ticket: string, opened: boolean, haloActive: boolean) => Promise<void>;
}) {
  const [glow, setGlow] = useState(true);
  useEffect(() => {
    setGlow(true);
    const timeout = window.setTimeout(() => setGlow(false), 3000);
    return () => window.clearTimeout(timeout);
  }, [notice.id, notice.ticket, notice.working]);
  const reported = useRef<string>(undefined);
  useEffect(() => {
    if (notice.working || !notice.ticket || !report || reported.current === notice.ticket) return;
    reported.current = notice.ticket;
    void report(notice.ticket, notice.opened === true, glow).catch(() => {});
  }, [notice, report, glow]);
  return <div className="cli-activity-surface agent-intake-surface" data-stage={notice.stage} data-breathing={notice.working && !glow}>
    <CliActivityIndicator stage={notice.stage} summary={notice.message} detail={notice.detail} dismiss={() => {}} view={{
      phase: notice.stage === "failed" || notice.stage === "aborted" ? "stopped" : notice.working ? "working" : "complete",
      active: glow || notice.working,
      call: {
        id: notice.id, command: notice.stage === "reading" || notice.stage === "page" ? "document read" : "project from-audio", source: notice.codex ? "codex" : "cli",
        status: notice.working ? "running" : "complete", startedAt: 0,
      },
    }} />
  </div>;
}
