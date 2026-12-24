import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../mockBackend";

export const pythonApi = {
  // ---- Python workbench ----
  pythonStatus: () =>
    inTauri ? invoke<PyStatus>("python_status") : Promise.resolve(NO_PY),
  pythonEnsure: () =>
    inTauri ? invoke<PyStatus>("python_ensure") : Promise.resolve(NO_PY),
  pythonInstall: () =>
    inTauri ? invoke<PyStatus>("python_install") : Promise.resolve(NO_PY),
  pythonRun: (runId: string, path: string) =>
    inTauri ? invoke<void>("python_run", { req: { runId, path } }) : Promise.reject(new Error("需在桌面版运行")),
  pythonStop: (runId: string) =>
    inTauri ? invoke<void>("python_stop", { runId }) : Promise.resolve(),
  pyWorkspaceDir: () =>
    inTauri ? invoke<string>("py_workspace_dir") : Promise.resolve(""),
  pyListFiles: () =>
    inTauri ? invoke<PyFile[]>("py_list_files") : Promise.resolve([] as PyFile[]),
  /** 按扩展名列工作区文件(如导出的看板 .html)。 */
  workspaceListFiles: (ext: string) =>
    inTauri ? invoke<PyFile[]>("workspace_list_files", { ext }) : Promise.resolve([] as PyFile[]),
  pyReadFile: (path: string) =>
    inTauri ? invoke<string>("py_read_file", { path }) : Promise.resolve(""),
  pyWriteFile: (path: string, content: string) =>
    inTauri ? invoke<void>("py_write_file", { path, content }) : Promise.resolve(),
  pyNewFile: (name?: string) =>
    inTauri ? invoke<PyFile>("py_new_file", { name: name ?? null }) : Promise.reject(new Error("需在桌面版运行")),
  pyDeleteFile: (path: string) =>
    inTauri ? invoke<void>("py_delete_file", { path }) : Promise.resolve(),
  pyRenameFile: (path: string, newName: string) =>
    inTauri ? invoke<PyFile>("py_rename_file", { path, newName }) : Promise.reject(new Error("需在桌面版运行")),
  pyPipInstall: (runId: string, packages: string[]) =>
    inTauri ? invoke<void>("py_pip_install", { runId, packages }) : Promise.reject(new Error("需在桌面版运行")),
  pyPlaywrightInstall: (runId: string) =>
    inTauri ? invoke<void>("py_playwright_install", { runId }) : Promise.reject(new Error("需在桌面版运行")),
  pyReadImage: (path: string) =>
    inTauri ? invoke<string>("py_read_image", { path }) : Promise.resolve(""),
  pyLint: (path: string) =>
    inTauri ? invoke<PyLintIssue[]>("py_lint", { path }) : Promise.resolve([] as PyLintIssue[]),
  pyComplete: (source: string, line: number, col: number) =>
    inTauri ? invoke<PyCompletion[]>("py_complete", { source, line, col }) : Promise.resolve([] as PyCompletion[]),
};

export interface PyLintIssue {
  line: number;
  col: number;
  code: string;
  message: string;
}
export interface PyCompletion {
  label: string;
  kind: string;
  apply: string;
}

export interface PyStatus {
  installed: boolean;
  extracting: boolean;
  bundled: boolean;
  /** 没内置时,这个平台能不能一键下载(有预建运行时且校验和已配置)。 */
  downloadable: boolean;
  downloading: boolean;
  /** 下载进度 0-100;解压阶段看 extracting。 */
  progress: number;
  version: string;
  python: string | null;
  workspace: string;
  error: string | null;
}
export interface PyFile {
  name: string;
  path: string;
  size: number;
}
const NO_PY: PyStatus = {
  installed: false,
  extracting: false,
  bundled: false,
  downloadable: false,
  downloading: false,
  progress: 0,
  version: "",
  python: null,
  workspace: "",
  error: "需在桌面版(Tauri)中运行",
};
