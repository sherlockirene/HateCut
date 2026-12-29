import { HostContext, hostCapabilities } from "../platform/hostCapabilities";
import { codexReadyMessage } from "../features/agent-guide/guideStages";
import { projectType } from "../shared/product";
import { isTauri } from "@tauri-apps/api/core";
import { codexFollow, codexUpdates, connectEditorSkill, prepareCodexIntegration, readCodexIntegration, readEditorSkillVersion, openEditorSkill, restoreEditorSkill, readCodexForeground, writeCodexForeground } from "../platform/nativeEditorHandoff";
import { LiveDemo } from "../platform/liveDemo";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import App from "../features/editor/App";
import { localEditorLayout } from "../features/editor/workspace/editorLayout";
import ImportPage, { useDroppedPaths } from "../features/projects/import/ImportPage";
import SharedSourceEditor from "../features/editor/SharedSourceEditor";
import ProjectHome from "../features/projects/ProjectHome";
import { CodexFinishedAt } from "../features/editor/activity/cliActivity";
import { useCodexWork } from "../features/projects/useCodexWork";
import { AgentIntakeFeedback, type IntakeNotice } from "../features/projects/AgentIntakeFeedback";
import ProjectRelinkView from "../features/projects/relink/ProjectRelinkView";
import { useProjectRelink } from "../features/projects/relink/useProjectRelink";
import { manageRecentProject } from "../features/projects/recent/manageRecentProject";
import { projectError } from "../features/projects/projectError";
import { readRecentProjects, rememberRecentSource, sourcePrefix } from "../features/projects/recent/recentProjects";
import { useRecentProjects } from "../features/projects/recent/useRecentProjects";
import { isProjectFile, projectExtensions, projectName } from "../features/projects/projectFiles";
import type { Workspace } from "../shared/workspace";
import { expandEditorWindow, restoreHomeWindow } from "../platform/editorWindow";
import {
  chooseDesktopProjectFile, createDesktopProject, createIntroDemo, introDemoAvailable, listenForDesktopProjectOpen, prepareDesktopProjectOpen,
  previewDesktopDelete, setActiveDesktopProject, takePendingDesktopProjectOpen, type ImportItem,
  reportPreparedProject, listenForPreparedAgentProjects, takePreparedAgentProjects, startPreparedProjectInBackground, type PreparedAgentProject,
} from "../platform/nativeProjects";
import { ProjectPerformance, performanceAvailable, readCapturePreference } from "../platform/projectPerformance";
import { readLocalMedia, type ImportedMedia } from "../features/projects/import/importMedia";
import {
  createProject, readProject, touchProject, writeEdit, writeProjectCache,
  type SavedEdit, type SourceProject,
} from "../platform/projects";

const skillVersion = { prepare: prepareCodexIntegration, check: readEditorSkillVersion, inspect: readCodexIntegration, open: openEditorSkill, restore: restoreEditorSkill };

type Session = { workspace: Workspace; media?: ImportedMedia; id?: string; edit?: SavedEdit; sourceProject?: SourceProject };

export default function AppShell() {
  const [page, setPage] = useState<"home" | "import" | "editor">("home");
  const [multitrackPath, setMultitrackPath] = useState<string>();
  const [projectTitle, setProjectTitle] = useState<string>();
  const [autoSpeech, setAutoSpeech] = useState(true);
  const [intakeNotice, setIntakeNotice] = useState<IntakeNotice>();
  useEffect(() => {
    if (!intakeNotice || intakeNotice.stage || intakeNotice.working) return;
    const timeout = window.setTimeout(() => setIntakeNotice(undefined), 4200);
    return () => window.clearTimeout(timeout);
  }, [intakeNotice]);
  const withIntake = (content: ReactNode) => <CodexFinishedAt.Provider value={finishedAt}>
    <HostContext.Provider value={host}>{content}</HostContext.Provider>
    {intakeNotice && <AgentIntakeFeedback key={intakeNotice.ticket ?? intakeNotice.id} notice={intakeNotice} report={reportPreparedProject} />}
  </CodexFinishedAt.Provider>;

  const [initialPaths, setInitialPaths] = useState<string[]>();
  const relink = useProjectRelink(openSourceProject, openProjectFile);
  const { missing } = relink;
  const [host] = useState(() => hostCapabilities(isTauri()));
  const { desktop } = host;
  const finishedAt = useCodexWork(desktop, setIntakeNotice);
  const [hasIntroDemo, setHasIntroDemo] = useState(false);
  const [followEnabled, setFollowEnabled] = useState<boolean>();
  const [updatesEnabled, setUpdatesEnabled] = useState<boolean>();
  const [codexForeground, setCodexForeground] = useState<boolean>();
  const writingForeground = useRef(false);
  const [foregroundBusy, setForegroundBusy] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void codexFollow().then(enabled => { if (active) setFollowEnabled(enabled); }, () => {});
    void codexUpdates().then(enabled => { if (active) setUpdatesEnabled(enabled); }, () => {});
    if (host.foreground) void readCodexForeground().then(enabled => { if (active) setCodexForeground(enabled); }, () => {});
    return () => { active = false; };
  }, [desktop, host.foreground]);
  async function setCodexPreference(enabled: boolean, preference: "updates" | "follow" | "foreground") {
    if (writingForeground.current) return;
    writingForeground.current = true;
    setForegroundBusy(true);
    try {
      if (preference === "follow") setFollowEnabled(await codexFollow(enabled));
      else if (preference === "updates") setUpdatesEnabled(await codexUpdates(enabled));
      else setCodexForeground(await writeCodexForeground(enabled));
    }
    catch (failure) { setListError(projectError(failure)); }
    finally { writingForeground.current = false; setForegroundBusy(false); }
  }
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void introDemoAvailable().then(available => { if (active) setHasIntroDemo(available); }, () => {});
    return () => { active = false; };
  }, [desktop]);
  const [live] = useState(() => import.meta.env.DEV && desktop ? new LiveDemo() : undefined);
  const demoPath = useRef<string>(undefined);
  const opening = useRef(0);
  const [armed, setArmed] = useState(() => performanceAvailable && desktop && readCapturePreference());
  const [performance] = useState(() => performanceAvailable && desktop ? new ProjectPerformance(setArmed, armed) : undefined);
  const enter = (path: string, mount: () => void) => performance ? performance.enter(path, mount) : mount();
  async function returnHome() {
    try { await performance?.leave(); }
    catch { setListError("未能停止性能采集，请重试。"); }
    setMultitrackPath(undefined);
    await home();
  }
  const [session, setSession] = useState<Session>();
  const { projects, loading, listError, setListError, loadProjects, addRecent } = useRecentProjects(desktop);
  const [saveError, setSaveError] = useState("");
  const [saveStatus, setSaveStatus] = useState("");
  const latestEdit = useRef<SavedEdit | undefined>(undefined);
  const pendingSave = useRef(Promise.resolve());

  const demo = multitrackPath && multitrackPath === demoPath.current ? live : undefined;
  useEffect(() => live?.connect(), [live]);
  useLayoutEffect(() => {
    if (!live) return;
    if (demoPath.current && !demo) {
      demoPath.current = undefined;
      live.leave();
    }
    live.home = (path) => {
      if (page !== "home" || opening.current || multitrackPath || session || missing || demoPath.current ||
        document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], .project-home-shell[aria-busy="true"]')) return "busy";
      if (loading) return "loading";
      if (path) {
        // No recent entry, active-agent handoff, or consumption of the user's
        // one-shot performance capture for the next real project.
        demoPath.current = path;
        setAutoSpeech(true);
        setProjectTitle("临时演示 · 测试信号（不保存）");
        setMultitrackPath(path);
        setPage("editor");
      }
      return "ready";
    };
  });
  const activePath = demo ? undefined : multitrackPath ?? (page === "editor" ? session?.sourceProject?.path : undefined);
  const editing = Boolean(multitrackPath || page === "editor");
  const homeAfterEditing = useRef(false);
  const windowResize = useRef(Promise.resolve());
  useEffect(() => {
    if (!desktop) return;
    if (editing) homeAfterEditing.current = true;
    else if (page !== "home" || !homeAfterEditing.current) return;
    let current = true;
    windowResize.current = windowResize.current.then(async () => {
      if (!current) return;
      if (editing) await expandEditorWindow(() => current);
      else {
        await restoreHomeWindow(() => current);
        if (current) homeAfterEditing.current = false;
      }
    }).catch(console.error);
    return () => { current = false; };
  }, [desktop, editing, page]);
  useEffect(() => {
    if (desktop) void setActiveDesktopProject(activePath ?? null).catch(console.error);
  }, [desktop, activePath]);

  useEffect(() => { if (page === "home" && !multitrackPath) void loadProjects(); }, [page, multitrackPath, loadProjects]);

  function open(next: Session) {
    latestEdit.current = undefined;
    setSaveError("");
    setSaveStatus(next.id ? "已保存" : "");
    setSession(next);
    setPage("editor");
    window.scrollTo(0, 0);
  }

  const save = useCallback((edit: SavedEdit) => {
    if (!session?.id) return;
    latestEdit.current = edit;
    setSaveStatus("正在保存…");
    const id = session.id;
    pendingSave.current = pendingSave.current.then(async () => {
      try {
        await writeEdit(id, edit);
        if (latestEdit.current === edit) { setSaveError(""); setSaveStatus("已保存"); }
      } catch (failure) {
        setSaveError(`保存项目失败。 ${projectError(failure)} 可点「返回首页」重试保存。`);
      }
    });
  }, [session?.id]);

  async function home() {
    if (session?.id) {
      await pendingSave.current;
      try {
        if (latestEdit.current) await writeEdit(session.id, latestEdit.current);
      } catch (failure) {
        setSaveError(`保存项目失败。 ${projectError(failure)} 可点「返回首页」重试保存。`);
        return;
      }
    }
    setSession(undefined);
    setPage("home");
    window.scrollTo(0, 0);
  }

  async function create(media: ImportedMedia, audio: File, text?: File, sourceProject?: SourceProject) {
    const cache = { workspace: media.workspace, draft: media.draft, preparedAudio: media.preparedAudio };
    const id = await createProject(audio.name, audio, text ? { name: text.name, file: text } : undefined, cache, sourceProject);
    open({ id, workspace: media.workspace, media, sourceProject });
  }

  async function openSourceProject(path: string, name: string, intake?: {
    canCommit(): boolean; mounted(): void; startSpeech: boolean;
  }) {
    await enter(path, () => {
      if (intake && !intake.canCommit()) return;
      setAutoSpeech(intake?.startSpeech ?? true);
      rememberRecentSource(path, name);
      relink.close();
      setSession(undefined);
      setPage("editor");
      setProjectTitle(name);
      setMultitrackPath(path);
      intake?.mounted();
    });
  }

  async function openProjectFile(path: string, name = projectName(path)) {
    opening.current++;
    try { await loadFile(path, name); }
    finally { opening.current--; }
  }

  async function loadFile(path: string, name: string) {
    const info = await prepareDesktopProjectOpen(path);
    name = info.title || name;
    if (info.missingMedia.length) {
      relink.show({ path, files: info.missingMedia, name });
    } else await openSourceProject(path, name);
  }

  async function pickProject() {
    if (opening.current) return;
    opening.current++;
    try {
      const path = await chooseDesktopProjectFile(projectType, projectExtensions);
      if (path) await openProjectFile(path);
    } finally { opening.current--; }
  }

  async function createNative(name: string, items: ImportItem[], append: boolean, retainPlayback?: boolean, cacheBudgetMib?: number, processing?: import("../features/projects/import/processingPlan").ProcessingPlan) {
    const path = await createDesktopProject(name, items, append, retainPlayback, cacheBudgetMib, processing);
    if (path) await openSourceProject(path, name);
  }

  function receiveHomeFiles(paths: string[]) {
    if (document.querySelector('[role="alertdialog"], dialog[open]')) return;
    const project = paths.find(isProjectFile);
    if (project) { void openProjectFile(project).catch((failure) => setListError(projectError(failure))); return; }
    setInitialPaths(paths);
    setPage("import");
  }
  useDroppedPaths(receiveHomeFiles, page === "home" && !multitrackPath && !missing);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    async function receive() {
      if (document.querySelector('[data-update-stage="installing"]')) return;
      const path = await takePendingDesktopProjectOpen().catch(() => null);
      if (active && path) void openProjectFile(path).catch((failure) => setListError(projectError(failure)));
    }
    const subscription = listenForDesktopProjectOpen(() => void receive());
    void subscription.then(() => receive(), () => {});
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        if (event.repeat || blockedIntake()) return;
        void pickProject().catch((failure) => setListError(projectError(failure)));
      }
    }
    window.addEventListener("keydown", key);
    return () => {
      active = false;
      window.removeEventListener("keydown", key);
      void subscription.then((unlisten) => unlisten(), () => {});
    };
  }, [desktop]);

  const intakeHome = useRef(false);
  useLayoutEffect(() => { intakeHome.current = page === "home" && !editing && !missing; });
  const blockedIntake = () => document.querySelector(
    'dialog[open], [role="dialog"], [role="alertdialog"], [data-update-stage="installing"], .project-home-shell[aria-busy="true"]',
  );

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let receiving = false;
    let again = false;
    const homeIsFree = () => active && intakeHome.current && !blockedIntake();
    async function display(entry: PreparedAgentProject) {
      if (entry.deleted) {
        await manageRecentProject(desktop, loadProjects, sourcePrefix + entry.path, "remove");
        setIntakeNotice({ id: entry.projectId, ticket: entry.ticket, codex: entry.codex,
          working: false, message: "已从最近项目移除" });
        return;
      }
      addRecent(entry.path, entry.title);
      const tell = (working: boolean, message: string, opened = false) => setIntakeNotice({
        ticket: entry.ticket, opened,
        id: entry.projectId, codex: entry.codex, working, message,
      });
      tell(true, "已添加新项目");
      // Show the new recent entry/halo before moving into the editor.
      await new Promise(resolve => window.setTimeout(resolve, 360));
      if (!active) return;
      let opened = false;
      let missingSource = false;
      if (!opening.current && homeIsFree()) {
        opening.current++;
        const canCommit = () => homeIsFree() && opening.current === 1;
        try {
          const info = await prepareDesktopProjectOpen(entry.path);
          missingSource = info.missingMedia.length > 0;
          if (!missingSource && canCommit()) {
            await openSourceProject(entry.path, info.title || entry.title, {
              canCommit, startSpeech: entry.startSpeech, mounted: () => { opened = true; },
            });
          }
        } catch { /* Keep the new item in Recent even when it cannot open. */ }
        finally { opening.current--; }
      }
      if (!active) return;
      if (!opened && !missingSource && entry.startSpeech && !document.querySelector('[data-update-stage="installing"]')) {
        void startPreparedProjectInBackground(entry).catch(() => {});
      }
      const place = opened ? "已打开新项目" : "已加入最近项目";
      const status = missingSource ? "，找不到原录音" : entry.state === "missingModels" ? "，请先安装转写组件"
        : entry.state === "started" ? "，转写已开始"
        : entry.state === "queued" ? "，转写已排队"
        : entry.state === "paused" ? "，转写已暂停"
        : entry.state === "failed" ? "，请检查转写任务"
        : entry.state === "notRequested" ? "，本次未安排转写" : "";
      tell(false, place + status, opened);
    }
    async function receive() {
      if (receiving) { again = true; return; }
      receiving = true;
      try {
        do {
          again = false;
          const entries = await takePreparedAgentProjects().catch(() => []);
          for (const project of entries ?? []) {
            if (!active) return;
            await display(project);
          }
        } while (active && again);
      } finally { receiving = false; }
    }
    const subscription = listenForPreparedAgentProjects(() => void receive());
    void subscription.then(() => receive(), () => {});
    return () => {
      active = false;
      void subscription.then(unlisten => unlisten(), () => {});
    };
  }, [desktop]);

  async function reopen(id: string) {
    if (id.startsWith(sourcePrefix)) {
      const path = id.slice(sourcePrefix.length);
      await openProjectFile(path, readRecentProjects().find((project) => project.id === id)?.name ?? projectName(path));
      return;
    }
    const { project, edit, cache } = await readProject(id);
    const file = new File([project.audio], project.name, { type: project.audio.type });
    const subtitle = project.subtitle && new File([project.subtitle.file], project.subtitle.name);
    const media = await readLocalMedia(file, subtitle, cache);
    if (!cache) await writeProjectCache(id, { workspace: media.workspace, draft: media.draft, preparedAudio: media.preparedAudio });
    await touchProject(id);
    const mount = () => open({ id, workspace: media.workspace, media, edit, sourceProject: project.sourceProject });
    if (project.sourceProject) await enter(project.sourceProject.path, mount);
    else mount();
  }

  if (missing) return withIntake(<ProjectRelinkView files={missing.files} busy={relink.busy} error={relink.error}
    onCancel={relink.close} onOpenWithoutMedia={relink.openWithoutMedia} onChooseFolder={relink.chooseFolder} />);

  if (multitrackPath) return withIntake(<SharedSourceEditor key={multitrackPath} path={multitrackPath} liveDemo={demo} projectTitle={projectTitle} autoSpeech={autoSpeech} onHome={() => void returnHome()} />);

  if (page === "editor" && session?.media && session.sourceProject) {
    return withIntake(<SharedSourceEditor key={session.sourceProject.path} path={session.sourceProject.path} onHome={() => void returnHome()}
      paired={{ media: session.media, stream: session.sourceProject.stream, edit: () => latestEdit.current ?? session.edit, save, error: saveError, saveStatus }} />);
  }

  if (page === "editor" && session) {
    return withIntake(<App layoutStorage={localEditorLayout} demo={session.workspace} media={session.media}
      onHome={stop => { stop(); void home(); }} savedEdit={session.edit} projectError={saveError} saveStatus={saveStatus} onSave={session.id ? save : undefined} />);
  }
  if (page === "import" && !desktop) {
    return <ImportPage onImport={create} onBack={() => void home()} />;
  }
  const creating = page === "import";
  return withIntake(<>
    <ProjectHome creating={creating} projects={projects} loading={loading} error={listError} onReload={() => void loadProjects()}
      capture={performance ? { armed, arm: value => performance.arm(value) } : undefined}
      onImport={() => { setInitialPaths(undefined); setPage("import"); }} onPick={desktop ? pickProject : undefined} onOpen={reopen}
      onTryExample={desktop && hasIntroDemo ? async () => openProjectFile(await createIntroDemo()) : undefined}
      onManage={(id, action, value) => manageRecentProject(desktop, loadProjects, id, action, value)}
      onPreviewDelete={host.trash ? id => previewDesktopDelete(id.slice(sourcePrefix.length)) : undefined}
      skillVersion={desktop ? skillVersion : undefined}
      follow={desktop ? { enabled: followEnabled, busy: foregroundBusy, change: enabled => void setCodexPreference(enabled, "follow") } : undefined}
      updates={desktop ? { enabled: updatesEnabled, busy: foregroundBusy, change: enabled => void setCodexPreference(enabled, "updates") } : undefined}
      foreground={host.foreground ? { enabled: codexForeground, busy: foregroundBusy, change: enabled => void setCodexPreference(enabled, "foreground") } : undefined}
      onConnectCodex={desktop ? async ticket => {
        const result = await connectEditorSkill(ticket);
        if (!result.connected) throw new Error("Codex 集成文件未就绪。");
        return result.channel === "development" ? "开发版已就绪，请在开发工作区使用 $podcast-edit-dev。" : codexReadyMessage;
      } : undefined} />
    {creating && <ImportPage initialPaths={initialPaths} onSubmit={createNative}
      onBack={() => { setInitialPaths(undefined); setPage("home"); }} />}
  </>);
}
