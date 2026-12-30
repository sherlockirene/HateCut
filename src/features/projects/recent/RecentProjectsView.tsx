import { AudioLines, HardDrive, MoreHorizontal } from "lucide-react";
import type { ProjectEntry } from "../../../platform/projects";
import type { ProjectAction } from "./manageRecentProject";
import { formatCacheBytes } from "../projectFiles";

type Props = {
  progress?: Record<string, string>;
  projects: ProjectEntry[];
  canTrash?: boolean;
  canClearCache?: boolean;
  dateId: string;
  busy: boolean;
  loading?: boolean;
  menu?: string;
  renameId?: string;
  nameValue: string;
  onOpen(id: string): void;
  onAction(id: string, action: ProjectAction, value?: string): void;
  onConfirmAction(project: ProjectEntry, action: "clear" | "delete"): void;
  onToggleMenu(key: string, button: HTMLButtonElement): void;
  onStartRename(project: ProjectEntry): void;
  onSubmitRename(id: string): void;
  onNameChange(name: string): void;
  onCancelRename(): void;
};

export function RecentProjectsView({ progress, projects, canTrash = true, canClearCache = true, dateId, busy, loading, menu, renameId, nameValue,
  onOpen, onAction, onConfirmAction, onToggleMenu, onStartRename, onSubmitRename, onNameChange, onCancelRename }: Props) {
  if (!projects.length) return null;
  return <ul className="project-list" role="list" aria-label="最近项目列表" aria-busy={loading || busy}>
    {projects.map((project, index) => {
      const { id, name, updated, linked, cacheBytes } = project;
      const action = (op: ProjectAction) => onAction(id, op);
      const cache = `${id}-cache`;
      const timestampId = `${dateId}-${index}`;
      return <li className="project-row" key={id} onDoubleClick={(event) => {
        if (!busy && event.target instanceof Element && !event.target.closest("button, input, .project-menu")) onOpen(id);
      }}>
        <button type="button" className="project-name" disabled={busy} onClick={() => onOpen(id)}
          title={name} aria-label={name} aria-describedby={updated > 0 ? timestampId : undefined}>
          <span className="project-symbol"><AudioLines size={18} strokeWidth={1.7} aria-hidden /></span>
          <span className="project-name-details">
            <span className="project-title-text">{name}</span>
            {progress?.[id] ? <small id={timestampId}>{progress[id]}</small> : updated > 0 && <time dateTime={new Date(updated).toISOString()} id={timestampId}>
              {new Date(updated).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}
            </time>}
          </span>
        </button>
        <div className="project-popover">
          <button className="project-cache" disabled={busy} aria-label={`${name} 的缓存 ${formatCacheBytes(cacheBytes)}`} aria-expanded={menu === cache}
            onClick={event => onToggleMenu(cache, event.currentTarget)}><HardDrive size={13} aria-hidden />{formatCacheBytes(cacheBytes)}</button>
          {menu === cache && <div className="project-menu">
            {project.cacheUsage && <div className="cache-summary">
              <strong>项目缓存　{formatCacheBytes(cacheBytes)}</strong>
              {project.cacheLimit && <progress aria-label="音频缓存占用" max={project.cacheLimit} value={Math.min(project.cacheUsage.pcm,project.cacheLimit)}/>}
              <div>解码音频 <span>{formatCacheBytes(project.cacheUsage.pcm)}</span></div>
              <div>波形 <span>{formatCacheBytes(project.cacheUsage.peaks)}</span></div>
              {project.cacheUsage.other > 0 && <div>其他缓存 <span>{formatCacheBytes(project.cacheUsage.other)}</span></div>}
              {project.retainPlayback ? <small>保留全部 · 清空后恢复按需缓存</small> :
                project.cacheLimit && <label>按需音频上限
                  <select value={project.cacheLimit / 1048576} disabled={busy || !canClearCache}
                    onKeyDown={event=>{if(event.key!=="Escape")event.stopPropagation();}}
                    onChange={event=>onAction(id,"budget",event.target.value)}>
                    {[512,1024,2048,4096,8192,16384].map(mib=><option key={mib} value={mib}>{mib<1024?"512 MiB":mib/1024+" GiB"}</option>)}
                  </select>
                </label>}
              {project.cacheLimit && project.cacheUsage.pcm>project.cacheLimit && <small>已超出预算，可清空后按需重建。</small>}
              <small>降低上限会回收旧音频缓存。原素材和剪辑记录会保留。</small>
            </div>}
            {linked && <button disabled={!project.cacheAvailable} onClick={() => action("reveal-cache")}>打开缓存位置</button>}
            {(!linked || canClearCache) && <button disabled={cacheBytes === 0 && !project.retainPlayback} onClick={() => onConfirmAction(project, "clear")}>清空缓存…</button>}
          </div>}
        </div>
        <div className="project-popover">
          <button className="project-icon" disabled={busy} aria-label={`${name} 的项目操作`} aria-expanded={menu === id}
            onClick={event => onToggleMenu(id, event.currentTarget)}><MoreHorizontal size={19} /></button>
          {menu === id && <div className="project-menu">
            {linked && <>
              <button onClick={() => onStartRename(project)}>重命名</button>
              <button onClick={() => action("reveal")}>在文件管理器显示</button>
              <button onClick={() => action("save-as")}>另存为 .podedit…</button>
              <button onClick={() => action("pack")}>打包项目和素材…</button>
              <button onClick={() => action("remove")}>从最近项目移除</button>
            </>}
            {(!linked || canTrash) && <button className="project-danger" onClick={() => onConfirmAction(project, "delete")}>删除项目…</button>}
          </div>}
        </div>
        {renameId === id && <form className="project-rename" onSubmit={(event) => {
          event.preventDefault(); onSubmitRename(id);
        }}><input aria-label="项目显示名称" value={nameValue} onChange={(event) => onNameChange(event.target.value)} autoFocus required />
          <button type="button" className="material-secondary" onClick={onCancelRename}>取消</button>
          <button className="material-secondary" type="submit">保存</button>
        </form>}
      </li>;
    })}
  </ul>;
}
