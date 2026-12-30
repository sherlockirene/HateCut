import { useCompactEditor } from "./useCompactEditor";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator, usePanelRef, type PanelImperativeHandle } from "react-resizable-panels";
import { libraryMinWidth, reviewMinWidth, readingLimits, readEditorLayout, writeEditorLayout, type EditorLayout, type EditorLayoutStorage } from "./editorLayout";

function panelSpaceInPixels(group: HTMLElement | null, dimension: "width" | "height") {
  // The completed layout arrives before the DOM updates the individual panel sizes.
  return Array.from(group?.children ?? []).reduce((size, child) =>
    child.hasAttribute("data-panel") ? size + child.getBoundingClientRect()[dimension] : size, 0);
}

export function useEditorLayout(layoutStorage: EditorLayoutStorage | undefined, canReview: boolean, multiTrack: boolean, sequenceOnly = false) {
  const compact = useCompactEditor();
  const [drawer, setDrawer] = useState<"library" | "review">();
  const [initialLayout] = useState(() => readEditorLayout(layoutStorage));
  const savedLayout = useRef(initialLayout);
  function saveLayout(patch: Partial<EditorLayout>) {
    savedLayout.current = { ...savedLayout.current, ...patch };
    writeEditorLayout(layoutStorage, savedLayout.current);
  }
  const [traceDensity, setTraceDensity] = useState(initialLayout.traceDensity);
  const [showMarks, setShowMarks] = useState(initialLayout.showMarks);
  const [reviewTab, setReviewTab] = useState<"speech" | "traces">(initialLayout.reviewTab ?? "speech");
  const touch = compact && sequenceOnly;
  const [desktopWave, setDesktopWave] = useState(initialLayout.waveExpanded);
  const [touchWave, setTouchWave] = useState(false);
  const showWave = touch ? touchWave : desktopWave;
  function defaultCompactHeight() {
    const wraps = typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches;
    return wraps || multiTrack ? 126 : 96;
  }
  const [initialTimelineHeight] = useState(() => initialLayout.waveExpanded
    ? initialLayout.waveHeight : initialLayout.compactHeight ?? defaultCompactHeight());
  const timelinePanel = usePanelRef();
  const wasTouch = useRef(touch);
  const touchHeight = useRef<number | undefined>(undefined);
  useEffect(() => {
    const restoreDesktop = wasTouch.current && !touch;
    wasTouch.current = touch;
    if (!restoreDesktop && !(touch && !showWave)) return;
    const { waveHeight, compactHeight } = savedLayout.current;
    const frame = requestAnimationFrame(() => {
      timelinePanel.current?.resize(touch
        ? 52
        : showWave ? waveHeight : compactHeight ?? defaultCompactHeight());
    });
    return () => cancelAnimationFrame(frame);
  }, [touch, showWave, timelinePanel]);
  const sidebarPanel = usePanelRef();
  const reviewPanel = usePanelRef();
  const readingGroup = useRef<HTMLDivElement>(null);
  const editorStack = useRef<HTMLDivElement>(null);
  const manuscriptPanel = useRef<HTMLDivElement>(null);
  const [initialReviewWidth] = useState(() => canReview && initialLayout.reviewOpen ? initialLayout.reviewWidth : 0);
  const [sidebarVisible, setSidebarVisible] = useState(initialLayout.libraryOpen);
  const [showReview, setShowReview] = useState(canReview && initialLayout.reviewOpen);
  const [readingWidth, setReadingWidth] = useState(Infinity);
  useEffect(() => {
    const group = readingGroup.current;
    if (!group) return;
    const measure = () => setReadingWidth(group.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    measure();
    return () => observer.disconnect();
  }, []);
  const { manuscriptMinimum, libraryMaximum, reviewMaximum } = readingLimits(readingWidth, canReview);
  const openSidebar = useCallback((panel: PanelImperativeHandle | null, preferred: number, minimum: number) => {
    if (!panel?.isCollapsed()) return;
    const manuscriptWidth = manuscriptPanel.current?.getBoundingClientRect().width ?? 0;
    panel.resize(Math.max(minimum, Math.min(preferred, Math.floor(manuscriptWidth - manuscriptMinimum))));
  }, [manuscriptMinimum]);

  useEffect(() => {
    if (compact && !canReview) setDrawer(old => old === "review" ? undefined : old);
    if (compact) {
      sidebarPanel.current?.collapse();
      reviewPanel.current?.collapse();
      return;
    }
    setDrawer(undefined);
    if (savedLayout.current.libraryOpen) openSidebar(sidebarPanel.current, savedLayout.current.libraryWidth, libraryMinWidth);
    if (!canReview || !savedLayout.current.reviewOpen) reviewPanel.current?.collapse();
    else openSidebar(reviewPanel.current, savedLayout.current.reviewWidth, reviewMinWidth);
  }, [compact, canReview, openSidebar, reviewPanel, sidebarPanel]);

  function toggleWave() {
    const expanded = !showWave;
    if (touch) return setTouchWave(expanded);
    const { waveHeight, compactHeight } = savedLayout.current;
    timelinePanel.current?.resize(expanded ? waveHeight : compactHeight ?? defaultCompactHeight());
    setDesktopWave(expanded);
    saveLayout({ waveExpanded: expanded });
  }

  function toggleLibrary() {
    if (compact) return setDrawer(old => old === "library" ? undefined : "library");
    const panel = sidebarPanel.current;
    if (!panel) return;
    const open = panel.isCollapsed();
    if (open) openSidebar(panel, savedLayout.current.libraryWidth, libraryMinWidth);
    else panel.collapse();
    saveLayout({ libraryOpen: open });
  }
  function toggleReview() {
    if (compact) return setDrawer(old => old === "review" ? undefined : "review");
    const panel = reviewPanel.current;
    if (!panel) return;
    const open = panel.isCollapsed();
    if (open) openSidebar(panel, savedLayout.current.reviewWidth, reviewMinWidth);
    else panel.collapse();
    saveLayout({ reviewOpen: open });
  }
  function chooseTraceMode(mode: "compact" | "full" | "hidden") {
    const density = mode === "hidden" ? traceDensity : mode;
    setTraceDensity(density);
    setShowMarks(mode !== "hidden");
    saveLayout({ showMarks: mode !== "hidden", traceDensity: density });
  }
  function toggleMarks() {
    chooseTraceMode(showMarks ? "hidden" : traceDensity);
  }
  function selectReview(tab: "speech" | "traces") {
    setReviewTab(tab);
    saveLayout({ reviewTab: tab });
  }
  function openSpeech() {
    setReviewTab("speech");
    if (compact) return setDrawer("review");
    openSidebar(reviewPanel.current, savedLayout.current.reviewWidth, reviewMinWidth);
    saveLayout({ reviewOpen: true, reviewTab: "speech" });
  }

  return {
    compact, touch, drawer, setDrawer,
    sidebarVisible: compact ? drawer === "library" : sidebarVisible,
    showReview: compact ? drawer === "review" : showReview, showWave, showMarks, reviewTab, canReview,
    toggleLibrary, toggleReview, toggleWave, toggleMarks, traceDensity, chooseTraceMode, selectReview, openSpeech,
    revealMarks: () => setShowMarks(true),
    panels: { touchHeight, initialLayout, editorStack, readingGroup, sidebarPanel, manuscriptPanel, reviewPanel, timelinePanel,
      initialReviewWidth, initialTimelineHeight, libraryMaximum, manuscriptMinimum, reviewMaximum,
      saveLayout, setSidebarVisible, setShowReview },
  };
}

export function EditorWorkspace({ layout, library, children, review, timeline, onReviewClose }: {
  layout: ReturnType<typeof useEditorLayout>;
  library: ReactNode;
  children: ReactNode;
  review: ReactNode;
  timeline: ReactNode;
  onReviewClose?: () => void;
}) {
  const { sidebarVisible, showReview, showWave, canReview, compact, drawer, setDrawer } = layout;
  const mini = layout.touch && !showWave;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const panel = dialog.current;
    if (!panel || !drawer) return;
    panel.showModal();
    return () => panel.close();
  }, [drawer, compact]);
  function close() {
    if (drawer === "review") onReviewClose?.();
    setDrawer(undefined);
  }
  const { touchHeight, initialLayout, editorStack, readingGroup, sidebarPanel, manuscriptPanel, reviewPanel, timelinePanel,
    initialReviewWidth, initialTimelineHeight, libraryMaximum, manuscriptMinimum, reviewMaximum,
    saveLayout, setSidebarVisible, setShowReview } = layout.panels;
  const [waveMinimum, setWaveMinimum] = useState(184);
  useEffect(() => {
    const stack = editorStack.current;
    if (!layout.touch || !showWave || !stack) return;
    const strip = stack.querySelector<HTMLElement>(".transport-strip");
    const board = stack.querySelector<HTMLElement>(".track-board");
    const ruler = board?.querySelector<HTMLElement>(".track-ruler");
    const divider = stack.querySelector<HTMLElement>(".editor-divider.horizontal");
    if (!strip || !board || !ruler) return;
    const observer = new ResizeObserver(() => {
      if (!stack.clientHeight || !strip.offsetHeight) return;
      const limit = Math.floor((stack.clientHeight - (divider?.offsetHeight ?? 0)) / 2);
      const content = strip.offsetHeight + Math.ceil(parseFloat(getComputedStyle(board).minHeight));
      setWaveMinimum(Math.min(limit, strip.offsetHeight + ruler.offsetHeight + 44));
      timelinePanel.current?.resize(Math.min(limit, touchHeight.current ?? content));
    });
    observer.observe(stack);
    observer.observe(strip);
    observer.observe(board);
    return () => observer.disconnect();
  }, [layout.touch, showWave, editorStack, touchHeight, timelinePanel]);
  return (
    <>
    {compact && drawer && <dialog className={`editor-drawer ${drawer}`} ref={dialog}
      aria-label={drawer === "library" ? "项目侧栏" : "核对总览"} onCancel={close}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="drawer-header">
        <strong>{drawer === "library" ? "项目导航" : "核对总览"}</strong>
        <button type="button" aria-label="关闭面板" onClick={close}>完成</button>
      </div>
      {drawer === "library" ? library : review}
    </dialog>}
    <Group orientation="vertical" className="editor-stack" elementRef={editorStack} onLayoutChanged={(sizes, { isUserInteraction }) => {
      if (!isUserInteraction) return;
      const height = panelSpaceInPixels(editorStack.current, "height") * sizes["editor-timeline"] / 100;
      if (layout.touch) {
        if (!mini && height > 0) touchHeight.current = height;
        return;
      }
      if (height > 0) saveLayout(showWave ? { waveHeight: height } : { compactHeight: height });
    }}>
      <Panel id="editor-reading" minSize="34%">
        <Group orientation="horizontal" className="editor-body" elementRef={readingGroup} onLayoutChanged={(layout, { isUserInteraction }) => {
          if (compact || !isUserInteraction) return;
          const space = panelSpaceInPixels(readingGroup.current, "width");
          if (!space) return;
          const left = space * layout["editor-library"] / 100;
          const right = space * layout["editor-speech-review"] / 100;
          saveLayout({
            libraryOpen: left > 0,
            ...(left > 0 && { libraryWidth: left }),
            ...(canReview && { reviewOpen: right > 0 }),
            ...(canReview && right > 0 && { reviewWidth: right }),
          });
        }}>
          <Panel id="editor-library" panelRef={sidebarPanel} defaultSize={!compact && initialLayout.libraryOpen ? initialLayout.libraryWidth : 0}
            minSize={libraryMinWidth} maxSize={libraryMaximum} collapsible groupResizeBehavior="preserve-pixel-size"
            onResize={(size) => setSidebarVisible(size.inPixels > 0)}>
            {!compact && library}
          </Panel>
          <Separator className="editor-divider vertical" aria-label="调整侧栏宽度" disabled={!sidebarVisible} hidden={compact || !sidebarVisible} />
          <Panel id="editor-manuscript" elementRef={manuscriptPanel} minSize={manuscriptMinimum}>
            {children}
          </Panel>
          <Separator className="editor-divider vertical" aria-label="调整核对侧栏宽度" disabled={!showReview} hidden={compact || !showReview} />
          <Panel id="editor-speech-review" panelRef={reviewPanel} defaultSize={compact ? 0 : initialReviewWidth}
            minSize={reviewMinWidth} maxSize={reviewMaximum}
            collapsible groupResizeBehavior="preserve-pixel-size" onResize={(size, _id, previous) => {
              if (size.inPixels === 0 && previous && previous.inPixels > 0) onReviewClose?.();
              setShowReview(size.inPixels > 0);
            }}>
            {!compact && review}
          </Panel>
        </Group>
      </Panel>
      <Separator hidden={mini} disabled={mini} className="editor-divider horizontal" aria-label="调整时间线高度" />
      <Panel id="editor-timeline" panelRef={timelinePanel} defaultSize={mini ? 52 : initialTimelineHeight}
        minSize={mini ? 52 : layout.touch ? waveMinimum : 82} maxSize={mini ? 52 : layout.touch ? "50%" : "66%"}
        groupResizeBehavior="preserve-pixel-size">
        {timeline}
      </Panel>
    </Group>
    </>
  );
}
