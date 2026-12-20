import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { readCliActivity, type CliActivity } from "../../../platform/cliActivity";
import { createTargetFeedback } from "./codexTarget";
import { CliActivityIndicator } from "./CliActivityIndicator";
import { CodexFinishedAt, visibleActivity, activityPollDelay, advanceActivity, dismissActivity, idleActivity, initialActivity } from "./cliActivity";


type Props = { main?: boolean; path: string; children: ReactNode; read?: () => CliActivity[] };

export function ProjectCliActivity({ path, children, read, main }: Props) {
  return <ActivityForProject key={path} path={path} main={main} read={read}>{children}</ActivityForProject>;
}

function ActivityForProject({ path, children, read, main }: Props) {
  const finished = useContext(CodexFinishedAt);
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<ReturnType<typeof initialActivity> | null>(null);
  const [view, setView] = useState(idleActivity);

  useEffect(() => {
    let canceled = false;
    let timer: number;
    let lastContact = Date.now();
    state.current = initialActivity(lastContact);
    const targets = !read && main && host.current ? createTargetFeedback(host.current, lastContact) : undefined;
    function apply(calls: CliActivity[], now: number) {
      if (canceled || !state.current) return;
      const previous = state.current;
      targets?.update(calls, now);
      state.current = advanceActivity(previous, calls, now, !!read);
      if (state.current.view !== previous.view) setView(state.current.view);
    }
    async function refresh() {
      try {
        const calls = read ? read() : await readCliActivity(path);
        lastContact = Date.now();
        apply(calls, lastContact);
      } catch {
        const now = Date.now();
        if (state.current && now - lastContact >= 1000) {
          const interrupted = Array.from(state.current.observed.values(), (call) =>
            call.status === "running" ? { ...call, status: "stopped" as const } : call);
          apply(interrupted, now);
        }
      } finally {
        if (!canceled && state.current) timer = window.setTimeout(refresh, activityPollDelay(state.current, !!read));
      }
    }
    void refresh();
    return () => { canceled = true; targets?.dispose(); window.clearTimeout(timer); };
  }, [path, read, main]);

  return <div ref={host} className="cli-activity-workspace cli-activity-surface">
    {children}
    <CliActivityIndicator view={visibleActivity(view, finished)} dismiss={() => {
      if (!state.current) return;
      state.current = dismissActivity(state.current);
      setView(state.current.view);
    }} />
  </div>;
}
