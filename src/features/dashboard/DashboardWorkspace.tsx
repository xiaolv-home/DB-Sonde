import Reveal from "../../components/Reveal";
import { useVisibleInterval } from "../../hooks/useVisibleInterval";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { resolveSemanticDocument } from "./semantic";
import { usePreferences } from "../../store/preferences";
import { tableDefaults, widgetTitle } from "./widgetFactory";
import * as service from "./dashboardService";
import * as transfer from "./transfer";
import { clearQueryCache } from "./query";
import { downloadOfflineHtml } from "./export/offlineHtml";
import { refineAnalysisDashboard } from "./refineAnalysisDashboard";
import AiProvenanceBanner from "./components/AiProvenanceBanner";
import { defaultMetricScope } from "../metrics/queryPlan";
import { isStaticWidget, placeWidget } from "./domain";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { DashboardTab } from "../../store/appStore";
import { useApp } from "../../store/appStore";
import { useDatasets } from "../datasets/datasetsStore";
import { resolveWidgetDatasets, reuseUnchanged } from "./resolveDatasets";
import {
  createDashboard,
  type DashboardDataset,
  type DashboardDocument,
  type DashboardDrillFilter,
  type DashboardWidget,
  type DashboardWidgetType,
} from "./domain";
import { useMetrics } from "../metrics/metricsStore";
import { dashboardRepository, watchDashboardList } from "./repository";
import { api } from "../../lib/api";
import { useDashboardRuntime, nextDrillPath, type ComponentFilterValue, type ComponentFilterValueMap, type DrillPathMap } from "./useDashboardRuntime";
import DashboardCanvas from "./components/DashboardCanvas";
import FieldPanel from "./studio/FieldPanel";
import Inspector from "./studio/Inspector";
import { useInspectorVisibility } from "./studio/inspectorVisibility";
import { FilterRail, TopBar } from "./studio/StudioBar";
import { addToShelf, targetShelf, widgetFromField } from "./studio/smart";
import { endFieldDrag, readDrag } from "./studio/Shelf";
import type { TableLayoutChange } from "./tableLayout";
import { nanoid } from "nanoid";
import "./studio/studio.css";
import "./studio/workbench.css";
import { useCanvasSelection } from "./studio/useCanvasSelection";
import GroupInspector from "./studio/GroupInspector";
import WidgetNavigator from "./studio/WidgetNavigator";
import DashboardStart from "./studio/DashboardStart";
import { useI18n } from "../../hooks/useI18n";
import { useConfirm } from "../../components/useConfirm";
import { type DashboardFilterValues } from "./filtering";
import { useDashboardHistory } from "./useDashboardHistory";

export default function DashboardWorkspace({ tab, active = true }: { tab: DashboardTab; active?: boolean }) {
  const { t } = useI18n();
  const { askConfirm, confirmDialog } = useConfirm();
  const centralMetrics = useMetrics(s => s.metrics);
  const [documents, setDocuments] = useState<DashboardDocument[]>([]);
  const [storedDocument, setDocument] = useState<DashboardDocument>();
  const document = useMemo(() => storedDocument ? resolveSemanticDocument(storedDocument, centralMetrics) : undefined, [storedDocument, centralMetrics]);
  const rootRef = useRef<HTMLDivElement>(null);
  const [filterValues, setFilterValues] = useState<DashboardFilterValues>({});
  const [componentFilterValues, setComponentFilterValues] = useState<ComponentFilterValueMap>({});
  const [drill, setDrill] = useState<DashboardDrillFilter>();
  const [loading, setLoading] = useState(true);
  const [openError, setOpenError] = useState<string>();
  const [openAttempt, setOpenAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [exportingHtml, setExportingHtml] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ summary: string; warnings: string[] }>();
  const [deleting, setDeleting] = useState(false);
  const importRequest = useRef(0);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(tab.id, dirty);
  const [preview, setPreview] = useState(false);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const inspector = useInspectorVisibility();
  /** 没选组件时字段面板浏览的数据集;新加的组件也默认用它,点开就能加字段。 */
  const [browseDatasetId, setBrowseDatasetId] = useState<string>();
  const editVersion = useRef(0);
  const markDirty = useCallback(() => {
    editVersion.current += 1;
    setDirty(true);
  }, []);
  const {
    canUndo,
    clearHistory,
    currentDocument,
    canRedo,
    redo: redoHistory,
    undo: undoHistory,
    updateDocument,
  } = useDashboardHistory(document, setDocument, markDirty);

  // 取数与版本历史:交给专用 hook,组件只保留状态编排。
  /* 取数管线只认「一段 SQL + 一个连接」。组件存的是数据集 id 和它选的维度/度量,
     这里编译成管线要的形状 —— 每个组件一份,因为同一个数据集选不同维度就是不同的
     查询。数据集是全局的,所以它一改,这里跟着重算,所有引用它的看板一起更新。 */
  const globalDatasets = useDatasets((s) => s.datasets);
  // 组件取数要靠这份列表编译 SQL,看板先于数据集面板打开时它还是空的。
  useEffect(() => { useDatasets.getState().ensureLoaded(); }, []);
  const connections = useApp((s) => s.connections);
  /* 上一次的编译结果。没变的那几份要沿用同一个对象,下游的 memo 才拦得住重算。 */
  const compiledRef = useRef<DashboardDataset[]>([]);
  const runtimeDocument = useMemo(() => {
    if (!document) return document;
    const kindOf = (connectionId: string) => connections.find((c) => c.id === connectionId)?.kind;
    const compiled = reuseUnchanged(
      compiledRef.current,
      resolveWidgetDatasets(document.widgets, globalDatasets, kindOf, document.metricScope, document.datasets, compiledRef.current),
    );
    compiledRef.current = compiled;
    return { ...document, datasets: compiled };
  }, [document, globalDatasets, connections]);

  const [drillPaths, setDrillPaths] = useState<DrillPathMap>({});
  const { runtime: canvasRuntime, retry } = useDashboardRuntime(
    runtimeDocument, centralMetrics, runtimeRevision, t, filterValues, drill, componentFilterValues, drillPaths, preview,
  );
  const drillDown = useCallback((widgetId: string, value: string) => {
    const widget = currentDocument()?.widgets.find(w => w.id === widgetId);
    const dims = widget?.options.chart?.drillDimensions ?? [];
    const bound = widget?.bindings.dimensions?.[0] ?? widget?.bindings.dimension ?? "";
    setDrillPaths(current => {
      const next = nextDrillPath(dims, current[widgetId] ?? [], value, bound);
      return next ? { ...current, [widgetId]: next } : current;
    });
  }, [currentDocument]);
  const drillTo = useCallback((widgetId: string, level: number) =>
    setDrillPaths(current => ({ ...current, [widgetId]: (current[widgetId] ?? []).slice(0, level) })), []);

  useEffect(() => {
    setOpenError(undefined);
    setLoading(true);
    return watchDashboardList(
      (items, initial) => {
        setDocuments(items);
        if (!initial) return;
        setLoading(false);
        /* 指名了某个看板却没找到,就别静默显示另一个 —— 那会让人以为"AI 建的看板
           是空的",实际是打开了别的板子。 */
        const requested = tab.documentId ? items.find((item) => item.id === tab.documentId) : undefined;
        if (tab.documentId && !requested) {
          useApp.getState().showToast({ kind: "error", text: `没找到看板 ${tab.documentId},它可能已被删除` });
        }
        /* 没指名看板就给白板。这里原本兜底取 items[0],于是从工具栏每开一次
           「看板设计」都是已存列表里的第一张(通常是 AI 生成的那张),想从头做
           只能一个个删掉它的组件。已存的看板从工具栏的页面列表里挑。 */
        const selected = requested ?? createDashboard(t("dashboard.untitled"));
        setDocument(selected);
        setFilterValues(Object.fromEntries(selected.filters.map((filter) => [filter.id, filter.defaultValue ?? ""])));
        /* 白板还没落库,把它的 id 挂到标签页上,切走再回来就会被当成「看板已被删除」
           而报错。等 save() 写进去 —— 那时它才真的存在。 */
        useApp.getState().updateDashboardTab(tab.id, requested
          ? { documentId: selected.id, title: selected.title }
          : { documentId: undefined, title: selected.title });
      },
      error => {
        setOpenError(String(error) || "读取失败");
        setLoading(false);
      },
    );
    /* 只认 tab.id。tab.documentId 是这个 effect 自己在末尾写上去的(新建的白板
       落到标签页上),列进依赖就会立刻再跑一遍、把刚建的板子覆盖掉。
       t 是 i18n 取词函数,只用来给白板起个默认名,不该触发重新加载。 */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, openAttempt]);

  const refreshDashboard = useCallback(() => {
    clearQueryCache();
    setRuntimeRevision(value => value + 1);
  }, []);
  useVisibleInterval(refreshDashboard, active && document?.refreshInterval ? document.refreshInterval * 1000 : null);

  // Magnify the mounted card in place. Keep table state, chart instances
  // and data intact. Scroll restoration runs before the next paint.
  const canvasRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState<string>();
  const restoreScroll = useRef<{ top: number; left: number } | null>(null);
  const expand = (id?: string) => {
    const el = canvasRef.current;
    if (el && id) restoreScroll.current = { top: el.scrollTop, left: el.scrollLeft };
    setExpanded(id);
  };
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el || !restoreScroll.current) return;
    if (expanded) el.scrollTo(0, 0);
    else {
      el.scrollTo(restoreScroll.current);
      restoreScroll.current = null;
    }
  }, [expanded]);

  const group = useCanvasSelection(document?.widgets, updateDocument, rootRef);
  const { selectedWidget, select: setSelectedWidgetId } = group;

  const updateTable = useCallback<TableLayoutChange>((id, patch) => {
    updateDocument((current) => {
      const widget = current.widgets.find((w) => w.id === id);
      if (widget?.type !== "table") return current;
      return service.patchWidget(current, id, { options: { table: { ...widget.options.table, ...patch } } });
    });
  }, [updateDocument]);

  const travel = (redo = false) => {
    const restored = redo ? redoHistory() : undoHistory();
    if (!restored) return;
    if (restored.title !== document?.title) useApp.getState().updateDashboardTab(tab.id, { title: restored.title });
    group.setIds(ids => ids.filter(id => restored.widgets.some(w => w.id === id)));
  };

  const updateWidget = (widget: DashboardWidget) =>
    updateDocument((current) => service.updateWidget(current, widget));

  /* 下面这些动作的文档改写逻辑都搬进了 dashboardService(纯函数,可单测、
     可被 AI Agent 的 Tool 调用)。组件这里只留 UI 编排:翻译标题、选中新对象、
     出错时弹 toast。 */
  /* edit 只能调一次 —— 它内部生成 nanoid,调两次会得到两个不同的 id,
     选中的就不是刚建出来的那个了。updateDocument 是同步的(见 useDashboardHistory),
     所以在 reducer 里算完顺手把 id 捞出来。 */
  const runEdit = <T,>(edit: (doc: DashboardDocument) => service.Created<T>, onDone?: (id: T) => void) => {
    let created: T | undefined;
    let failed: string | undefined;
    updateDocument((current) => {
      try {
        const result = edit(current);
        created = result.id;
        return result.doc;
      } catch (error) {
        failed = String(error).replace(/^Error:\s*/, "");
        return current;
      }
    });
    if (failed) useApp.getState().showToast({ kind: "error", text: failed });
    else if (created !== undefined) onDone?.(created);
  };

  const addWidget = (type: DashboardWidgetType) =>
    runEdit(
      (doc) => service.addWidget(doc, {
        type, title: widgetTitle(type, t), tableDefaults: tableDefaults(usePreferences.getState()),
        datasetId: isStaticWidget(type) ? undefined : lastDatasetId(),
      }),
      group.locate,
    );

  /** 新组件默认用哪个数据集:正在浏览的,其次是看板里最近一个组件用的。 */
  const lastDatasetId = () => {
    if (browseDatasetId && globalDatasets.some((d) => d.id === browseDatasetId)) return browseDatasetId;
    const used = [...(document?.widgets ?? [])].reverse().find((w) => w.datasetId && globalDatasets.some((d) => d.id === w.datasetId));
    return used?.datasetId ?? (globalDatasets.length === 1 ? globalDatasets[0].id : undefined);
  };

  /** 字段拖到画布上:落在某张卡片上就加进那张,落在空白处就按字段长出一张新图。 */
  const dropField = (event: React.DragEvent) => {
    const payload = readDrag(event);
    endFieldDrag();
    if (!payload || payload.from || !document) return;
    event.preventDefault();
    const card = (event.target as HTMLElement).closest<HTMLElement>("[data-widget-id]");
    const target = card ? document.widgets.find((w) => w.id === card.dataset.widgetId) : undefined;
    if (target) {
      const dataset = globalDatasets.find((d) => d.id === (target.datasetId || lastDatasetId()));
      const field = dataset?.fields.find((f) => f.name === payload.name);
      const shelf = field ? targetShelf(target, field) : undefined;
      if (!dataset || !field || !shelf) {
        useApp.getState().showToast({ kind: "info", text: dataset ? "这张卡片放不下这个字段" : "这个字段不在这张卡片的数据集里" });
        return;
      }
      updateWidget(addToShelf({ ...target, datasetId: dataset.id }, shelf, field.name, dataset));
      setSelectedWidgetId(target.id);
      return;
    }
    const dataset = globalDatasets.find((d) => d.fields.some((f) => f.name === payload.name) && d.id === lastDatasetId())
      ?? globalDatasets.find((d) => d.fields.some((f) => f.name === payload.name));
    const created = dataset ? widgetFromField(dataset, payload.name) : undefined;
    if (!created) return;
    // 落点换算成网格坐标:拖到哪就放在哪附近
    const grid = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(".dash-canvas");
    let x = 0, y = 0;
    if (grid) {
      const rect = grid.getBoundingClientRect();
      const styles = getComputedStyle(grid);
      const row = (parseFloat(styles.gridAutoRows) || 60) + (parseFloat(styles.rowGap) || 8);
      x = Math.max(0, Math.min(12 - created.w, Math.floor(((event.clientX - rect.left) / rect.width) * 12) - Math.floor(created.w / 2)));
      y = Math.max(0, Math.floor((event.clientY - rect.top + grid.scrollTop) / row));
    }
    const top = document.widgets.filter((w) => !w.parentId);
    const free = !top.some((w) => x < w.x + w.w && x + created.w > w.x && y < w.y + w.h && y + created.h > w.y);
    const placed = free ? { ...created, x, y } : placeWidget(created, top);
    updateDocument((current) => ({ ...current, widgets: [...current.widgets, placed] }));
    setSelectedWidgetId(placed.id);
  };

  const addChildWidget = (parentId: string, tabId: string, type: DashboardWidgetType) => {
    if (type === "container") return;
    runEdit(
      (doc) => service.addWidget(doc, {
        type, title: widgetTitle(type, t), parentId, tabId, tableDefaults: tableDefaults(usePreferences.getState()),
      }),
      group.locate,
    );
  };

  const duplicateWidget = (id: string) => {
    const source = document?.widgets.find((item) => item.id === id);
    if (!source) return;
    runEdit(
      (doc) => service.duplicateWidget(doc, id, t("dashboard.copyName", { name: source.title })),
      group.locate,
    );
  };

  const toggleWidget = (id: string) => updateDocument((current) => service.toggleWidget(current, id));

  const deleteWidget = (id: string) => group.remove([id]);

  const save = async () => {
    // ⌘S 可能在尺寸输入框仍有焦点时触发，失焦提交后读取最新文档。
    const snapshot = currentDocument() ?? document;
    if (!snapshot || saving || deleting) return;
    const savingVersion = editVersion.current;
    setSaving(true);
    try {
      const next = {
        ...snapshot,
        revision: dirty || snapshot !== document ? snapshot.revision + 1 : snapshot.revision,
        updatedAt: new Date().toISOString(),
      };
      const saved = await dashboardRepository.save(next);
      // 保存期间发生的新编辑仍是未保存状态，不能被较早的响应覆盖。
      if (snapshot.id !== currentDocument()?.id) return;
      if (savingVersion !== editVersion.current) {
        useApp.getState().updateDashboardTab(tab.id, { documentId: saved.id });
        return;
      }
      setDocument(saved);
      setDirty(false);
      useApp.getState().updateDashboardTab(tab.id, { documentId: saved.id, title: saved.title });
      useApp.getState().showToast({ kind: "success", text: t("dashboard.saved") });
    } catch (error) {
      useApp.getState().showToast({ kind: "error", text: String(error) });
    } finally {
      setSaving(false);
    }
  };

  // 注:「发布 / 版本回滚」UI 已按用户要求移除(觉得没用)。仓库层与 Rust 端的
  // publish / list_dashboard_versions 仍保留,想恢复只需把 VersionControls 接回来。

  /**
   * 把编辑器整个切到另一份文档上。
   *
   * 「选一页」「新建」「导入」原来各写了一遍同样的十几行清空 —— 一旦加了新的
   * UI 态(下钻路径、组件级筛选就是后加的),只要漏改一处就会带着上一份看板的
   * 残留进新文档,而且看起来一切正常。合成一个入口。
   */
  const openDocument = (next: DashboardDocument, opts: { dirty: boolean }) => {
    editVersion.current++;
    importRequest.current++;
    restoreScroll.current = null;
    setExpanded(undefined);
    setExportNotice(undefined);
    setBrowseDatasetId(undefined);
    setDocument(next);
    setSelectedWidgetId(undefined);
    setFilterValues(Object.fromEntries((next.filters ?? []).map((filter) => [filter.id, filter.defaultValue ?? ""])));
    setDrill(undefined);
    setDrillPaths({});
    setComponentFilterValues({});
    clearHistory();
    setDirty(opts.dirty);
    useApp.getState().updateDashboardTab(tab.id, { documentId: opts.dirty ? undefined : next.id, title: next.title });
  };

  /* 确认一律走应用内弹框:tauri-plugin-dialog 把原生 confirm 换成了 async 函数,
     返回的 Promise 恒为真,「取反 confirm 结果」的写法永远放行。 */
  const selectDocument = async (id: string) => {
    if (currentDocument()?.id === id) return;
    const app = useApp.getState();
    if (app.tabs.some(item => item.kind === "dashboard" && item.documentId === id && item.id !== tab.id)) {
      app.openDashboardTab(id);
      return;
    }
    if (dirty && !(await askConfirm(t("dashboard.confirmSwitch"), t("dashboard.unsaved"), "放弃修改"))) return;
    const next = documents.find((item) => item.id === id);
    if (next) openDocument(next, { dirty: false });
  };

  const newDocument = async () => {
    if (dirty && !(await askConfirm(t("dashboard.confirmNew"), t("dashboard.unsaved"), "放弃修改"))) return;
    openDocument(createDashboard(t("dashboard.untitled")), { dirty: true });
  };

  const [storagePath, setStoragePath] = useState("");
  useEffect(() => { void api.dashboardStoragePath().then(setStoragePath).catch(() => setStoragePath("")); }, []);

  /* 最后一张也能删 —— 删完开一张空白的。原来这里直接 return,按钮点了没反应,
     人只会以为「这软件不让删」。 */
  const deleteDocument = async (id: string) => {
    if (saving || deleting || currentDocument()?.id !== id) return;
    const target = currentDocument()!;
    const persisted = documents.some(item => item.id === id);
    const message = persisted ? "删除“" + target.title + "”？草稿、发布版本与历史都会移除，无法恢复。"
      : "放弃未保存的看板“" + target.title + "”？";
    if (!await askConfirm(message, "删除看板", "删除") || currentDocument() !== target) return;
    setDeleting(true);
    try {
      if (persisted) await dashboardRepository.delete(id);
      // Another board, or a newer edit, must survive a slow delete.
      if (currentDocument() === target) {
        const openTabs = useApp.getState().tabs;
        const next = documents.find(item => item.id !== id &&
          !openTabs.some(t => t.kind === "dashboard" && t.documentId === item.id && t.id !== tab.id));
        openDocument(next ?? createDashboard(t("dashboard.untitled")), { dirty: false });
      } else if (currentDocument()?.id === id) {
        useApp.getState().updateDashboardTab(tab.id, { documentId: undefined });
        markDirty();
      }
      useApp.getState().showToast({ kind: "success", text: "页面已删除" });
    } catch (error) {
      useApp.getState().showToast({ kind: "error", text: String(error) });
    } finally {
      setDeleting(false);
    }
  };

  const exportJson = () => { if (document) transfer.downloadJson(document); };

  const exportHtml = async () => {
    if (!document || exportingHtml) return;
    if (document.widgets.length === 0) {
      useApp.getState().showToast({ kind: "info", text: t("dashboard.publishNeedsWidget") });
      return;
    }
    setExportingHtml(true);
    useApp.getState().showToast({ kind: "info", text: "正在烘焙数据并生成离线网页…" });
    try {
      /* 导出要的是取数用的那份 —— 组件选的数据集和维度已经编译成 SQL,原始文档里
         没有这些,传它导出的会是一张空板。 */
      const { mb, workspaceFile, warnings } = await downloadOfflineHtml(runtimeDocument ?? document, centralMetrics, t, {
        values: filterValues, drill, components: componentFilterValues, paths: drillPaths,
      });
      const summary = "已导出“" + document.title + "”（" + mb + " MB）" + (workspaceFile ? " · 文件 / " + workspaceFile : "");
      if (document.id === currentDocument()?.id) setExportNotice(warnings.length ? { summary, warnings } : undefined);
      useApp.getState().showToast(warnings.length
        ? { kind: "warn", text: summary + " · 请检查 " + warnings.length + " 条导出提示" }
        : { kind: "success", text: summary });
    } catch (error) {
      useApp.getState().showToast({ kind: "error", text: `导出失败:${String(error)}` });
    } finally {
      setExportingHtml(false);
    }
  };

  const importJson = async () => {
    if (dirty && !(await askConfirm(t("dashboard.confirmSwitch"), t("dashboard.unsaved"), "放弃修改"))) return;
    const request = ++importRequest.current;
    const original = currentDocument();
    void transfer.pickDashboardFile()
      .then((picked) => {
        if (!picked || request !== importRequest.current) return;
        if (currentDocument() !== original) {
          useApp.getState().showToast({ kind: "warn", text: "当前看板已更改，已取消导入。请保存后重试。" });
          return;
        }
        openDocument(picked.doc, { dirty: true });
        useApp.getState().showToast({ kind: "success", text: picked.from === "html"
          ? "已从导出的网页还原看板,可继续编辑"
          : "看板已导入,请检查后保存" });
      })
      .catch((error) => useApp.getState().showToast({ kind: "error", text: `导入失败:${String(error)}` }));
  };

  /* 键盘:⌘S 存、⌘Z 撤销、⌘E 切预览、⌘D 复制、⌫ 删选中的组件、Esc 取消选中。
     在输入框里打字时只认 ⌘S —— 别的键是给文字用的。 */
  const onKey = (event: React.KeyboardEvent) => {
    if (deleting || confirmDialog) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || (event.target as HTMLElement).isContentEditable;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === "s") {
      event.preventDefault();
      if (typing) (event.target as HTMLElement).blur();
      void save();
      return;
    }
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (expanded) {
      if (event.key === "Escape") { event.preventDefault(); expand(); }
      return;
    }
    if (typing) return;
    if (mod && key === "e") { event.preventDefault(); setPreview(v => !v); return; }
    if (preview || !event.currentTarget.contains(event.target as Node)) return;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (mod && (key === "z" || key === "y")) {
      event.preventDefault();
      travel(key === "y" || event.shiftKey);
    } else if (mod && key === "a") {
      event.preventDefault(); group.all();
    } else if (group.selection.length) {
      if (mod && key === "d") { event.preventDefault(); group.duplicate(); }
      else if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); group.remove(); }
      else if (event.key === "Escape") setSelectedWidgetId(undefined);
      else if (arrows[event.key] && !mod && !event.altKey && !(event.target as HTMLElement).closest('[role="tablist"], [role="slider"], .st-inspector')) {
        event.preventDefault();
        const [dx, dy] = arrows[event.key];
        group.layout(group.selection, { dx, dy, resize: event.shiftKey && group.selection.length === 1 });
      }
    }
  };

  if (openError) return <div className="object-state" role="alert">
    <span>无法打开看板</span><small>{openError}</small>
    <button className="btn sm" onClick={() => setOpenAttempt(n => n + 1)}>重新加载</button>
  </div>;
  if (loading || !document) return <div className="object-state"><Loader2 size={18} className="spin" />{t("dashboard.loading")}</div>;

  return (
    <div inert={deleting} className={`dashboard-workspace st-studio ${preview ? "preview" : ""}`} data-expanded={expanded ? "true" : undefined} onKeyDown={onKey} tabIndex={-1} ref={rootRef}>
      <TopBar
        document={document}
        documents={documents}
        dirty={dirty || !documents.some(item => item.id === document.id)}
        saving={saving}
        preview={preview}
        canUndo={canUndo}
        exportingHtml={exportingHtml}
        storagePath={storagePath}
        onTitle={(title) => { updateDocument((current) => ({ ...current, title })); useApp.getState().updateDashboardTab(tab.id, { title }); }}
        onSelectDocument={(id) => void selectDocument(id)}
        onNewDocument={() => void newDocument()}
        onDuplicateDocument={() => openDocument({ ...structuredClone(document), id: `dashboard-${nanoid(10)}`, title: `${document.title} 副本`, revision: 1, status: "draft", updatedAt: new Date().toISOString() }, { dirty: true })}
        inspectorOpen={inspector.open}
        onToggleInspector={inspector.toggle}
        fieldsOpen={fieldsOpen}
        onToggleFields={() => setFieldsOpen((open) => !open)}
        onAddWidget={addWidget}
        onPreview={() => setPreview(value => !value)}
        onUndo={() => travel()}
        canRedo={canRedo}
        onRedo={() => travel(true)}
        navigator={document.widgets.length ? <WidgetNavigator widgets={document.widgets} runtime={canvasRuntime}
          selected={group.selection} locate={group.locate} /> : null}
        onCompact={() => group.layout(document.widgets.filter(w => !w.parentId).map(w => w.id), "compact")}
        onSave={() => void save()}
        onDelete={() => void deleteDocument(document.id)}
        onImport={importJson}
        onExportJson={exportJson}
        onExportHtml={() => void exportHtml()}
        onRefreshInterval={(refreshInterval) => updateDocument((current) => ({ ...current, refreshInterval }))}
      />
      {exportNotice && <div className="st-export-notice" role="status">
        <details>
          <summary>{exportNotice.summary} · 查看 {exportNotice.warnings.length} 条导出提示</summary>
          <ul>{exportNotice.warnings.map((message, i) => <li key={i}>{message}</li>)}</ul>
        </details>
        <button className="btn ghost sm" onClick={() => setExportNotice(undefined)}>关闭</button>
      </div>}
      <FilterRail
        document={document}
        preview={preview || Boolean(expanded)}
        values={filterValues}
        drill={drill}
        runtime={canvasRuntime}
        onRetry={retry}
        onReset={() => {
          setDrillPaths({}); setComponentFilterValues({}); setDrill(undefined);
          setFilterValues(Object.fromEntries(document.filters.map(f => [f.id, f.defaultValue ?? ""])));
        }}
        canReset={Boolean(drill || Object.values(drillPaths).some(p => p.length) ||
          Object.values(componentFilterValues).some(v => v.start || v.end || Object.values(v.selections).some(list => list.length)) ||
          document.filters.some(f => (filterValues[f.id] ?? f.defaultValue ?? "") !== (f.defaultValue ?? "")))}
        onScope={(start, end) => updateDocument((current) => ({ ...current, metricScope: { ...(current.metricScope ?? defaultMetricScope()), start, end } }))}
        onClearScope={() => updateDocument((current) => ({ ...current, metricScope: undefined }))}
        onAddFilter={(filter) => { updateDocument((current) => ({ ...current, filters: [...current.filters, filter] })); setFilterValues((v) => ({ ...v, [filter.id]: "" })); }}
        onChangeFilter={(filter) => updateDocument((current) => service.updateFilter(current, filter))}
        onRemoveFilter={(id) => {
          setFilterValues((current) => { const next = { ...current }; delete next[id]; return next; });
          updateDocument((current) => service.deleteFilter(current, id));
        }}
        onValue={(id, value) => setFilterValues((current) => ({ ...current, [id]: value }))}
        onClearDrill={() => setDrill(undefined)}
        onRefresh={refreshDashboard}
      />
      <div className="st-body">
        <Reveal direction="left" className="st-field-rail" open={!preview && fieldsOpen}>
          <FieldPanel widget={selectedWidget} datasetId={lastDatasetId()} onDataset={setBrowseDatasetId}
            onChange={updateWidget} onCollapse={() => setFieldsOpen(false)} />
        </Reveal>
        <main className="dash-canvas-shell st-canvas" ref={canvasRef}
          onPointerDown={event => {
            if (!preview && !expanded && event.target === event.currentTarget && event.button === 0) group.setIds([]);
          }}
          onDragOver={(event) => { if (!preview && !expanded && event.dataTransfer.types.includes("application/x-sonde-field")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}
          onDrop={(event) => { if (!preview && !expanded) dropField(event); }}>
          {document.aiProvenance && <AiProvenanceBanner provenance={document.aiProvenance}
            onOptimize={!preview && !document.widgets.some((w) => w.type === "container" || w.parentId) ? () => {
              updateDocument((current) => refineAnalysisDashboard(current, centralMetrics));
              useApp.getState().showToast({ kind: "success", text: "版式已优化，可撤销。保存后保留这些修改。" });
            } : undefined} />}
          {!preview && !document.widgets.length ? (
            <DashboardStart datasets={globalDatasets} activeId={lastDatasetId()} onDataset={setBrowseDatasetId}
              onAdd={addWidget} onImport={importJson} onCreate={widgets => {
                updateDocument(current => ({ ...current, widgets }));
                if (!widgets[0]?.datasetId) group.locate(widgets[0].id);
              }} />
          ) : <DashboardCanvas key={document.id} staticRender
            widgetReasons={document.aiProvenance?.widgetReasons}
            widgets={document.widgets}
            datasets={runtimeDocument?.datasets ?? []}
            metrics={document.metrics}
            runtime={canvasRuntime}
            componentFilterValues={componentFilterValues}
            onComponentFiltersChange={(widgetId: string, value: ComponentFilterValue) => setComponentFilterValues((current) => ({ ...current, [widgetId]: value }))}
            expanded={expanded}
            onExpand={expand}
            selection={group.selection}
            retry={retry}
            preview={preview}
            onSelect={group.select}
            onLayout={group.layout}
            onSelection={group.setIds}
            onTableChange={updateTable}
            onDelete={deleteWidget}
            onDuplicate={duplicateWidget}
            onToggle={toggleWidget}
            onAddChild={addChildWidget}
            onDrill={setDrill}
            drillPaths={drillPaths}
            onDrillDown={drillDown}
            onDrillTo={drillTo}
          />}
        </main>
        <Reveal direction="right" className="st-inspector-rail" open={!preview && inspector.open} keepMounted={!preview}>
          <aside className="st-inspector" aria-label="组件属性">
            {group.cards.length > 1 ? (
              <GroupInspector cards={group.cards}
                onSelect={group.setIds} onLayout={op => group.layout(group.selection, op)}
                onDuplicate={group.duplicate} onDelete={() => group.remove()} onVisible={group.visibility} />
            ) : (
              <Inspector widget={selectedWidget} onDataset={setBrowseDatasetId}
                scope={document.metricScope} onChange={updateWidget}
                onDelete={(id) => { deleteWidget(id); setSelectedWidgetId(undefined); }} />
            )}
          </aside>
        </Reveal>
      </div>
      {confirmDialog}
    </div>
  );
}
