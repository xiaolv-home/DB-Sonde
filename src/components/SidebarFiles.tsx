import { renameScript } from "../lib/scriptWrites";
import { useCallback, useEffect, useState } from "react";
import { Plus, SquarePen, Trash2, FileCode2, Globe, Code2, FolderOpen, History } from "lucide-react";
import { useApp } from "../store/appStore";
import { api, type PyFile } from "../lib/api";

import { useI18n } from "../hooks/useI18n";
import { parseDashboardHtml } from "../features/dashboard/export/htmlImport";
import { dashboardRepository } from "../features/dashboard/repository";

/** Files: saved SQL scripts + Python scripts (backed by the workspace dir). */
export default function FilesPanel({ onOpenHistory }: { onOpenHistory: () => void }) {
  const { t } = useI18n();
  const savedQueries = useApp((s) => s.savedQueries);
  const [pyFiles, setPyFiles] = useState<PyFile[]>([]);
  const [pyDir, setPyDir] = useState("");
  const [boardFiles, setBoardFiles] = useState<PyFile[]>([]);
  const showToast = useApp(state => state.showToast);
  const listFailed = useCallback((error: unknown) => {
    showToast({ kind: "warn", text: t("files.panel.loadFailed", { reason: String(error) }) });
  }, [t, showToast]);
  const refreshPy = useCallback(() => api.pyListFiles().then(setPyFiles).catch(listFailed), [listFailed]);
  const refreshBoards = useCallback(() => api.workspaceListFiles("html").then(setBoardFiles).catch(listFailed), [listFailed]);
  useEffect(() => {
    void refreshPy();
    void refreshBoards();
    api.pyWorkspaceDir().then(setPyDir).catch(listFailed);
  }, [refreshPy, refreshBoards, listFailed]);
  /** 点导出的看板网页 → 从里面还原成新草稿并打开编辑(数据会重新查库)。 */
  const openBoard = async (file: PyFile) => {
    try {
      const html = await api.pyReadFile(file.path);
      const doc = parseDashboardHtml(html, file.name.replace(/\.html?$/i, ""));
      if (!doc) throw new Error(t("files.panel.invalidPage"));
      const saved = await dashboardRepository.save(doc);
      useApp.getState().openDashboardTab(saved.id);
      useApp.getState().showToast({ kind: "success", text: t("files.panel.restored", { file: file.name }) });
    } catch (e) {
      useApp.getState().showToast({ kind: "error", text: t("files.panel.openFailed", { reason: String(e) }) });
    }
  };
  const deleteBoard = async (path: string) => {
    /* 删不掉要说话。原来是 .catch(() => {}) —— 紧接着 refresh 把文件又读回来,
       用户看到的是"点了删除,它闪一下又回来了",没有任何解释。
       这个文件里新建、打开都会弹错误提示,唯独删除不吭声。 */
    try {
      await api.pyDeleteFile(path);
    } catch (e) {
      useApp.getState().showToast({ kind: "error", text: t("files.panel.deleteFailed", { reason: String(e) }) });
    }
    void refreshBoards();
  };
  const newPy = async () => {
    try {
      const f = await api.pyNewFile();
      await refreshPy();
      useApp.getState().openPythonTab({ name: f.name, path: f.path });
    } catch (e) {
      useApp.getState().showToast({ kind: "error", text: String(e) });
    }
  };
  const deletePy = async (path: string) => {
    const state = useApp.getState();
    if (state.tabs.some(tab => tab.kind === "python" && tab.path === path)) {
      state.showToast({ kind: "warn", text: t("python.closeBeforeDelete") });
      return;
    }
    try {
      await api.pyDeleteFile(path);
    } catch (e) {
      useApp.getState().showToast({ kind: "error", text: t("files.panel.deleteFailed", { reason: String(e) }) });
    }
    void refreshPy();
  };
  const [renaming, setRenaming] = useState<{ path: string; value: string } | null>(null);
  const commitRename = async () => {
    if (!renaming) return;
    const { path, value } = renaming;
    setRenaming(null);
    const old = pyFiles.find((f) => f.path === path);
    const next = value.trim().replace(/\.py$/i, "");
    if (!old || !next || next === old.name.replace(/\.py$/i, "")) return;
    try {
      const state = useApp.getState();
      if (state.tabs.some(tab => tab.kind === "python" && tab.path === path && tab.running)) {
        state.showToast({ kind: "warn", text: t("python.busy") });
        return;
      }
      await renameScript(path, async () => {
        const file = await api.pyRenameFile(path, next);
        useApp.getState().renamePythonFile(path, file);
      }, t("python.fileBusy"));
      await refreshPy();
    } catch (e) {
      useApp.getState().showToast({ kind: "error", text: t("files.panel.renameFailed", { reason: String(e) }) });
    }
  };
  return (
    <div className="files-panel">
      <div className="files-group">
        <div className="files-group-head">
          <span>{t("files.panel.sql")}</span>
          <button className="fg-add" title={t("files.panel.history")} onClick={onOpenHistory}>
            <History size={13} />
          </button>
        </div>
        {savedQueries.length === 0 ? (
          <div className="side-empty sm">{t("files.panel.noSql")}</div>
        ) : (
          <div className="sq-list">
            {savedQueries.map((q) => (
              <div
                key={q.id}
                className="sq-row"
                title={q.name}
                onClick={() => useApp.getState().openSavedQuery(q.id)}
              >
                <FileCode2 size={13} className="sq-icon" />
                <span className="sq-name">{q.name}</span>
                <button
                  className="sq-del"
                  title={t("files.panel.delete")}
                  onClick={(e) => {
                    e.stopPropagation();
                    useApp.getState().deleteSavedQuery(q.id);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="files-group">
        <div className="files-group-head">{t("files.panel.pages")}</div>
        {boardFiles.length === 0 ? (
          <div className="side-empty sm">{t("files.panel.noPages")}</div>
        ) : (
          <div className="sq-list">
            {boardFiles.map((f) => (
              <div key={f.path} className="sq-row" title={`${f.path}\n${t("files.panel.restore")}`} onClick={() => void openBoard(f)}>
                <Globe size={13} className="sq-icon" style={{ color: "var(--c-table)" }} />
                <span className="sq-name">{f.name.replace(/\.html?$/i, "")}</span>
                <button
                  className="sq-del"
                  title={t("files.panel.removePage")}
                  onClick={(e) => { e.stopPropagation(); void deleteBoard(f.path); }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="files-group">
        <div className="files-group-head">
          <span>{t("files.panel.python")}</span>
          <button
            className="fg-add"
            title={pyDir ? pyDir + "\n" + t("files.panel.openDirectory") : t("files.panel.directory")}
            onClick={() => {
              if (!pyDir) return;
              void import("@tauri-apps/plugin-opener")
                .then((m) => m.revealItemInDir(pyDir))
                .catch(() => {});
            }}
          >
            <FolderOpen size={13} />
          </button>
          <button className="fg-add" title={t("files.panel.new")} onClick={newPy}>
            <Plus size={13} />
          </button>
        </div>
        {pyFiles.length === 0 ? (
          <div className="side-empty sm">
            {t("files.panel.emptyPy")}
          </div>
        ) : (
          <div className="sq-list">
            {pyFiles.map((f) => (
              <div
                key={f.path}
                className="sq-row"
                title={f.path}
                onDoubleClick={() => setRenaming({ path: f.path, value: f.name.replace(/\.py$/i, "") })}
                onClick={() => {
                  if (renaming?.path === f.path) return;
                  useApp.getState().openPythonTab({ name: f.name, path: f.path });
                }}
              >
                <Code2 size={13} className="sq-icon" style={{ color: "var(--amber)" }} />
                {renaming?.path === f.path ? (
                  <input
                    className="qt-rename sq-rename"
                    autoFocus
                    value={renaming.value}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenaming({ path: f.path, value: e.target.value })}
                    onBlur={() => void commitRename()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void commitRename();
                      else if (e.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  <span className="sq-name">{f.name}</span>
                )}
                <button
                  className="sq-act"
                  title={t("files.panel.rename")}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenaming({ path: f.path, value: f.name.replace(/\.py$/i, "") });
                  }}
                >
                  <SquarePen size={12} />
                </button>
                <button
                  className="sq-del"
                  title={t("files.panel.delete")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void deletePy(f.path);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
