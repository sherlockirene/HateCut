import { useCallback, useEffect, useRef, useState } from "react";
import { activateBrowserAudio } from "../platform/browserPlayback";
import { HostContext, hostCapabilities } from "../platform/hostCapabilities";
import { json, onRemoteResume, pairRemote, heartbeat } from "../platform/remoteSession";
import type { ProjectEntry } from "../platform/projects";
import SharedSourceEditor from "../features/editor/SharedSourceEditor";
import ProjectHome from "../features/projects/ProjectHome";
import { pendingUpload, sendRecording, uploadReceipt } from "../platform/remoteUpload";
import { ProcessingOptions, useProcessingOptions } from "../features/projects/import/ProcessingOptions";
import "./remote.css";

const host = hostCapabilities(false);
const current = "hatecut.remote.project";
export default function RemoteSession() {
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [project, setProject] = useState<ProjectEntry>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<number>();
  const [retry, setRetry] = useState<{ input: File; id: string; plan: import("../shared/processingPlan").ProcessingPlan }>();
  const [uncertain, setUncertain] = useState(false);
  const transfer = useRef<ReturnType<typeof sendRecording> | undefined>(undefined);
  const uploading = progress !== undefined;
  const generation = useRef(0);
  const options = useProcessingOptions();
  const [selected, select] = useState<File>();
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    if (transfer.current) return;
    const version = ++generation.current;
    let notice = "";
    try {
      await pairRemote();
      if (version !== generation.current) return;
      const id = sessionStorage.getItem(pendingUpload);
      if (id) {
        setUncertain(true);
        const receipt = await uploadReceipt(id);
        if (version !== generation.current) return;
        if (receipt.state === "pending") throw Error("桌面仍在处理录音，请稍后确认。");
        if (receipt.state === "done") {
          sessionStorage.setItem(current, receipt.id);
          setRetry(undefined);
        } else notice = "上次上传没有完成，请重新上传。";
        sessionStorage.removeItem(pendingUpload);
        setUncertain(false);
      }
      const list = await json<ProjectEntry[]>("", "projects");
      if (version !== generation.current) return;
      setProjects(list);
      setProject(list.find(item => item.id === sessionStorage.getItem(current)));
      setError(notice);
    } catch (failure) {
      if (version === generation.current) setError((failure as Error).message);
    } finally {
      if (version === generation.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(heartbeat, 10000);
    const expire = () => {
      generation.current++;
      sessionStorage.removeItem(pendingUpload);
      setUncertain(false);
      setRetry(undefined);
      setLoading(false);
      sessionStorage.removeItem(current);
      setProject(undefined);
      setProjects([]);
      setError("连接已失效，请重新扫码");
    };
    window.addEventListener("remote-expired", expire);
    const unavailable = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id || id !== sessionStorage.getItem(current)) return;
      generation.current++;
      sessionStorage.removeItem(current);
      setProject(undefined);
      setProjects(list => list.filter(item => item.id !== id));
      setError("该项目已移走或不再共享，请选择其他项目。");
      setLoading(false);
    };
    window.addEventListener("remote-project-gone", unavailable);
    const unsubscribe = onRemoteResume(() => {
      if (!sessionStorage.getItem(current) && !transfer.current) void load();
    });
    return () => {
      clearInterval(timer);
      window.removeEventListener("remote-expired", expire);
      window.removeEventListener("remote-project-gone", unavailable);
      unsubscribe();
    };
  }, [load]);

  useEffect(() => {
    if (!project) return;
    const activate = () => activateBrowserAudio();
    document.addEventListener("touchend", activate, { capture: true, passive: true });
    document.addEventListener("click", activate, true);
    return () => {
      document.removeEventListener("touchend", activate, true);
      document.removeEventListener("click", activate, true);
    };
  }, [project]);

  async function upload(input: File, id: string = crypto.randomUUID(), plan = options.value) {
    if (input.size > 512 * 1024 * 1024) return setError("请选择 512 MiB 以内的音频。");
    if (transfer.current || sessionStorage.getItem(pendingUpload)) return;
    const version = ++generation.current;
    sessionStorage.setItem(pendingUpload, id);
    setRetry(undefined);
    setError("");
    setProgress(0);
    const task = transfer.current = sendRecording(input, id, setProgress, plan);
    try {
      const projectId = await task.done;
      if (version !== generation.current) return;
      sessionStorage.setItem(current, projectId);
      sessionStorage.removeItem(pendingUpload);
    } catch (failure) {
      if (version !== generation.current) return;
      setProgress(101);
      setRetry({ input, id, plan });
      try {
        const receipt = await uploadReceipt(id, failure);
        if (version !== generation.current) return;
        if (receipt.state === "conflict") {
          sessionStorage.removeItem(pendingUpload);
          setRetry(undefined);
          setError("上传编号已用于其他录音，请重新选择文件。");
          return;
        }
        if (receipt.state === "pending") throw Error();
        sessionStorage.removeItem(pendingUpload);
        if (receipt.state === "missing") {
          setError((failure as Error).message);
          if ((failure as Error).name === "AbortError") setRetry(undefined);
          return;
        }
        sessionStorage.setItem(current, receipt.id);
        setRetry(undefined);
      } catch {
        if (version !== generation.current) return;
        setUncertain(true);
        setError("尚未确认上传结果，恢复连接后请先查询，避免重复创建。");
        return;
      }
    } finally {
      transfer.current = undefined;
      setProgress(undefined);
    }
    await load();
  }
  return <HostContext.Provider value={host}>
    {project ? <SharedSourceEditor key={project.id} path={project.id} projectTitle={project.name} autoSpeech={false}
      onHome={() => { sessionStorage.removeItem(current); setProject(undefined); void load(); }} /> : <>
      <ProjectHome projects={projects} error={error} loading={loading} creating={uploading || uncertain}
        onReload={load} onImport={() => file.current?.click()}
        onOpen={async id => { sessionStorage.setItem(current, id); setProject(projects.find(item => item.id === id)); }}
        onManage={async () => { throw Error("请在桌面管理工程文件"); }} />
      {(uploading || uncertain || retry) && <div className="remote-progress" role="status">
        {progress !== undefined && (progress < 100 ? <>
          <progress aria-label="上传进度" max={100} value={progress} /> 上传 {progress}%
          <button onClick={() => transfer.current?.cancel()}>取消上传</button>
        </> : progress === 100 ? "正在创建项目…" : "正在核对上传结果…")}
        {!uploading && (uncertain ? <button onClick={load}>确认上传结果</button> : retry && <>
          <button onClick={() => upload(retry.input, retry.id, retry.plan)}>重新上传</button>
          <button onClick={() => setRetry(undefined)}>关闭</button>
        </>)}
      </div>}
      {selected && <dialog className="new-project-sheet upload-options" aria-label="导入录音"
        ref={node => { if (node && !node.open) node.showModal(); }} onCancel={() => select(undefined)}>
        <strong>{selected.name}</strong>
        <ProcessingOptions options={options} />
        <footer><button onClick={() => select(undefined)}>取消</button>
          <button onClick={() => { select(undefined); void upload(selected); }}>上传并创建</button></footer>
      </dialog>}
      <input hidden ref={file} type="file" accept=".wav,.mp3,.m4a,.flac" onChange={event => {
        const input = event.target.files?.[0];
        event.target.value = "";
        if (input) select(input);
      }} />
    </>}
  </HostContext.Provider>;
}
