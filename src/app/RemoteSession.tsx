import { useCallback, useEffect, useRef, useState } from "react";
import { activateBrowserAudio } from "../platform/browserPlayback";
import { HostContext, hostCapabilities } from "../platform/hostCapabilities";
import { json, pairRemote, request } from "../platform/remoteSession";
import type { ProjectEntry } from "../platform/projects";
import SharedSourceEditor from "../features/editor/SharedSourceEditor";
import ProjectHome from "../features/projects/ProjectHome";
import "./remote.css";

const host = hostCapabilities(false);
const current = "hatecut.remote.project";
export default function RemoteSession() {
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [project, setProject] = useState<ProjectEntry>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    try {
      await pairRemote();
      const list = await json<ProjectEntry[]>("", "projects");
      setProjects(list);
      setProject(list.find(item => item.id === sessionStorage.getItem(current)));
      setError("");
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const expire = () => {
      sessionStorage.removeItem(current);
      setProject(undefined);
      setProjects([]);
      setError("连接已失效，请重新扫码");
    };
    window.addEventListener("remote-expired", expire);
    window.addEventListener("online", load);
    return () => {
      window.removeEventListener("remote-expired", expire);
      window.removeEventListener("online", load);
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

  async function upload(input: File) {
    if (input.size > 512 * 1024 * 1024) return setError("请选择 512 MiB 以内的音频。");
    setUploading(true);
    try {
      const response = await request("", "upload", input, AbortSignal.timeout(1800000));
      sessionStorage.setItem(current, (await response.json()).id);
      await load();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setUploading(false);
    }
  }
  return <HostContext.Provider value={host}>
    {project ? <SharedSourceEditor key={project.id} path={project.id} projectTitle={project.name} autoSpeech={false}
      onHome={() => { sessionStorage.removeItem(current); setProject(undefined); void load(); }} /> : <>
      <ProjectHome projects={projects} error={error} loading={loading} creating={uploading}
        onReload={load} onImport={() => file.current?.click()}
        onOpen={async id => { sessionStorage.setItem(current, id); setProject(projects.find(item => item.id === id)); }}
        onManage={async () => { throw Error("请在桌面管理工程文件"); }} />
      {uploading && <p className="remote-progress" role="status">正在上传并创建项目…</p>}
      <input hidden ref={file} type="file" accept=".wav,.mp3,.m4a,.flac" onChange={event => {
        const input = event.target.files?.[0];
        event.target.value = "";
        if (input) void upload(input);
      }} />
    </>}
  </HostContext.Provider>;
}
