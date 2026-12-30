import { minScale, maxScale, useCanvasPinch } from "./useCanvasPinch";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TransformWrapper, TransformComponent, type ReactZoomPanPinchRef } from "react-zoom-pan-pinch";
import { LocateFixed, Maximize, Minus, Plus, GitBranch, X } from "lucide-react";
import type { ProjectSnapshot } from "../../../platform/nativeProjectSnapshots";
import { clockLabel } from "../../timeline/WorkspaceTimeline";
import { versionMap } from "./versionMap";
import "./VersionCanvas.css";

export type MapPosition = { key: string; x: number; y: number; scale: number };
export default function VersionCanvas({items, query, details, save, position}: {
  position: { current: MapPosition | null };
  items: ProjectSnapshot[]; query: string; details: (item: ProjectSnapshot) => ReactNode; save: () => void;
}) {
  const [expanded, expand] = useState(new Set<number>());
  const [selected, select] = useState<number>();
  useEffect(() => select(undefined), [query]);
  const [scale, zoom] = useState(100);
  const controls = useRef<ReactZoomPanPinchRef>(null);
  const bounds = useRef<HTMLDivElement>(null);
  useCanvasPinch(bounds, controls);
  const nodes = useMemo(() => versionMap(items,query,expanded),[items,query,expanded]);
  const byId = useMemo(() => new Map(items.map(i => [i.id,i])), [items]);
  const {positions, hit, width, height} = useMemo(() => ({
    positions: new Map(nodes.map(n => [n.id,n])),
    hit: nodes.find(n => n.hit),
    width: nodes.reduce((max,n) => Math.max(max,n.x),0) + 224,
    height: nodes.reduce((max,n) => Math.max(max,n.y),0) + 124,
  }), [nodes]);
  const active = items.find(i=>i.active);
  const choice = positions.has(selected ?? -1) ? byId.get(selected ?? -1) : undefined;
  const path = useMemo(() => {
    const ids = new Set<number>();
    let cursor = positions.get(choice?.id ?? 0);
    while (cursor) {
      ids.add(cursor.id);
      cursor = cursor.parent === null ? undefined : positions.get(cursor.parent);
    }
    return ids;
  }, [positions, choice]);
  function focus(id: number, animate = 200) {
    const n = positions.get(id);
    const el = bounds.current;
    if (!n || !el) return;
    const factor = id===0 && active ? Math.min(1,(el.clientWidth-24)/440) : 1;
    const left = id === 0 ? el.clientWidth-192*factor-Math.min(32,el.clientWidth*.035) : el.clientWidth/2-96;
    controls.current?.setTransform(left-n.x*factor,(el.clientHeight-46)/2-(n.y+46)*factor,factor,animate);
  }
  const target = hit?.id ?? 0;
  const key = items.map(i=>i.id + (i.active?"*":"")).join(",");
  const initial = useRef(position.current);
  function fit() {
    const el = bounds.current;
    if (!el) return;
    const ratio = Math.max(.08,Math.min(1,el.clientWidth/width,(el.clientHeight-56)/height));
    controls.current?.setTransform((el.clientWidth-width*ratio)/2,(el.clientHeight-56-height*ratio)/2,ratio,200);
  }
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const saved = initial.current;
      initial.current = null;
      if (saved?.key===key && !query) controls.current?.setTransform(saved.x,saved.y,saved.scale,0);
      else focus(target,0);
    });
    return () => cancelAnimationFrame(frame);
  },[target,nodes]);
  return <div className="version-canvas" ref={bounds}>
    <TransformWrapper ref={controls} minScale={minScale} maxScale={maxScale} limitToBounds={false}
      doubleClick={{disabled:true}} onTransformed={(_,s)=>{
        zoom(Math.round(s.scale*100));
        if (!query && !expanded.size) position.current={key,x:s.positionX,y:s.positionY,scale:s.scale};
      }}>
      <TransformComponent wrapperClass="version-stage">
        <div className="version-sheet" style={{width,height,flexShrink:0}}>
          <svg width={width} height={height} aria-hidden>
            {nodes.map(n=>{
              const p = n.parent === null ? undefined : positions.get(n.parent);
              if (!p) return null;
              const mid=n.x-28;
              return <path key={n.id} className={path.has(n.id)?"route":undefined}
                d={`M${p.x+192} ${p.y+46} C${mid} ${p.y+46} ${mid} ${n.y+46} ${n.x} ${n.y+46}`} />;
            })}
          </svg>
          {nodes.map(n=>{
            const item = byId.get(n.id);
            return <button type="button" key={n.id} data-version={n.id} data-parent={n.parent}
              data-active={item?.active || undefined} data-related={choice && path.has(n.id)}
              className="map-card" data-kind={item?"saved":n.id?"fold":"work"}
              aria-pressed={selected===n.id || n.hit} style={{left:n.x,top:n.y}}
              title={item?.name} onDoubleClick={()=>focus(n.id)}
              onClick={()=>{
                if (n.id<0) {
                  expand(new Set([...expanded,-n.id]));
                  requestAnimationFrame(()=>requestAnimationFrame(()=>{
                    const first=bounds.current?.querySelector<HTMLElement>(`[data-version="${-n.id}"]`);
                    if(first) controls.current?.zoomToElement(first,1,180);
                  }));
                } else if (item) select(selected===n.id?undefined:n.id);
                else save();
              }}>
              {item ? <>
                <small>#{item.id} · {item.active?"当前来源":!item.lineageKnown?"来源未记录":item.parentId==null?"起始版本":byId.has(item.parentId)?"源自 #"+item.parentId:"上级已删除"}</small>
                <strong>{item.name}</strong>
                <span>{clockLabel(item.durationFrames/48000).split(".")[0]} · {new Date(item.createdMs).toLocaleDateString("zh-CN")}</span>
              </> : n.id ? <><GitBranch size={15}/>展开 {n.folded.length} 个版本</> :
              <><small>● 正在编辑</small><strong>当前工作区</strong><span>{!active?"保存首个快照":active.workspaceChanged?"有新修改 · 保存快照":"保存快照"}</span></>}
            </button>;
          })}
        </div>
      </TransformComponent>
    </TransformWrapper>
    {query.trim()&&!hit&&<span className="map-empty">没有匹配的版本</span>}
    {!choice && nodes.length>6 && <div className="map-overview" aria-hidden>
      <svg viewBox={`0 0 ${width} ${height}`}>
        {nodes.map(n=><rect key={n.id} x={n.x} y={n.y} width="192" height="80" rx="16"
          className={path.has(n.id)?"route":undefined} onClick={()=>focus(n.id)}/>)}
      </svg>
    </div>}
    <div className="map-tools">
      <button type="button" aria-label="缩小" onClick={()=>controls.current?.zoomOut()}><Minus size={15}/></button>
      <button type="button" title="还原比例" onClick={()=>focus(target)}>{scale}%</button>
      <button type="button" aria-label="放大" onClick={()=>controls.current?.zoomIn()}><Plus size={15}/></button>
      <button type="button" aria-label="适应画布" onClick={fit}><Maximize size={15}/></button>
      <button type="button" aria-label="定位工作区" onClick={()=>{select(undefined);focus(0);}}><LocateFixed size={15}/></button>
      <button type="button" onClick={()=>expand(expanded.size?new Set():new Set([-1]))}>{expanded.size?"收起":"展开全部"}</button>
    </div>
    {choice && <aside className="map-detail">
      <button type="button" aria-label="关闭版本详情" onClick={()=>select(undefined)}><X size={14}/></button>
      <strong>#{choice.id}　{choice.name}</strong>
      <p>{choice.parentId ? "源自 #"+choice.parentId+" · "+(byId.get(choice.parentId)?.name??"上级已删除") : choice.lineageKnown?"起始版本":"来源未记录"}</p>
      <p>保存于 {new Date(choice.createdMs).toLocaleString("zh-CN")}</p>
      {details(choice)}
    </aside>}
  </div>;
}
