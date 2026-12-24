import { Braces, CodeXml, Database, FileOutput, History, LayoutDashboard, LayoutPanelLeft, Palette } from "lucide-react";
import type { PreferenceKey } from "../../lib/preferenceModel";

export const categories = [
  { id: "appearance", icon: Palette, zh: "外观与字体", en: "Appearance" },
  { id: "sql", icon: Braces, zh: "SQL 编辑器", en: "SQL editor" },
  { id: "grid", icon: Database, zh: "数据表格", en: "Data grid" },
  { id: "layout", icon: LayoutPanelLeft, zh: "工作区", en: "Workspace" },
  { id: "history", icon: History, zh: "历史与 AI", en: "History & AI" },
  { id: "export", icon: FileOutput, zh: "复制与导出", en: "Copy & export" },
  { id: "python", icon: CodeXml, zh: "Python 编辑器", en: "Python editor" },
  { id: "dashboard", icon: LayoutDashboard, zh: "看板设计", en: "Dashboard" },
] as const;
export type Category = typeof categories[number]["id"];
export type ExistingKey = "language" | "theme" | "syntaxTheme" | "sidebarWidth" |
  "resultHeight" | "pyOutputHeight" | "inspector" | "ai";
export type SettingKey = PreferenceKey | ExistingKey;
type Label = [category: Category, zh: string, en: string, zhHint?: string, enHint?: string];

// Search, grouping and reset use the same catalogue. Storage keys remain locale-independent.
export const labels: Record<SettingKey, Label> = {
  uiSize: ["appearance", "界面字号", "Interface size", "菜单、工具栏和侧栏", "Menus, toolbars and sidebar"],
  dataSize: ["appearance", "数据字号", "Data size", "表数据、查询结果和图表", "Tables, query results and charts"],
  sqlSize: ["appearance", "SQL 编辑字号", "SQL font size", "每次调整 0.5 px", "Adjust in 0.5 px steps"],
  theme: ["appearance", "界面主题", "Theme"],
  language: ["appearance", "界面语言", "Language"],
  reduceMotion: ["appearance", "减少动效", "Reduce motion", "关闭时遵循系统设置", "Follow the system when off"],
  queryLimit: ["sql", "单条查询最多返回行数", "Maximum rows per query", "限制 SQL 编辑器的结果大小，减少内存占用", "Limit SQL result size to reduce memory use"],
  syntaxTheme: ["sql", "语法配色", "Syntax theme"],
  sqlFont: ["sql", "等宽字体", "Editor font"],
  sqlLineHeight: ["sql", "行距倍数", "Line height"],
  indent: ["sql", "缩进空格数", "Spaces per indent"],
  wrap: ["sql", "长行自动换行", "Wrap long lines"],
  lineNumbers: ["sql", "显示行号", "Line numbers"],
  activeLine: ["sql", "高亮当前行", "Highlight active line"],
  suggestions: ["sql", "输入时自动补全提示", "Suggest while typing", "关闭后仍可手动唤起补全", "Manual completion remains available"],
  uppercase: ["sql", "SQL 关键字自动大写", "Uppercase SQL keywords", "在输入或粘贴时转换", "Applies to typing and pasting"],
  punctuation: ["sql", "中文标点转英文", "Convert full-width punctuation", "仅转换代码中的标点", "Only in SQL code"],
  sqlFolding: ["sql", "显示代码折叠按钮", "Show folding controls"],
  autoPairs: ["sql", "自动补齐括号和引号", "Auto-close brackets and quotes"],
  bracketMatch: ["sql", "高亮配对括号", "Highlight matching brackets"],
  matchSelection: ["sql", "高亮相同的选中文本", "Highlight selection matches"],
  whitespace: ["sql", "显示空白字符", "Show whitespace", "仅作标记，保留原文", "Marks whitespace without editing it"],
  rowHeight: ["grid", "数据行高", "Row height"],
  pageSize: ["grid", "每次加载行数", "Rows per page", "下次打开表时生效，当前表保留原分页", "Applies to newly opened tables"],
  aggregate: ["grid", "选区统计方式", "Selection summary", "与表格右下角的统计条同步", "Shared with the grid summary bar"],
  nullText: ["grid", "NULL 显示方式", "NULL display", "只改变显示，复制和导出保持原值", "Presentation only. Leaves copied and exported values intact."],
  numericRight: ["grid", "数字右对齐", "Right-align numbers"],
  showTypes: ["grid", "表头显示字段类型", "Show column types"],
  stripes: ["grid", "隔行底色", "Alternating rows"],
  columnLines: ["grid", "显示列分隔线", "Column dividers"],
  hintDelay: ["grid", "表头悬停提示", "Column tooltip delay"],
  csvSeparator: ["export", "CSV 分隔符", "CSV separator", "影响复制 CSV 和导出 CSV。单元格直接复制仍使用制表符。", "Applies to Copy CSV and CSV exports. Grid copy stays tab-separated."],
  csvEndings: ["export", "CSV 换行符", "CSV line endings"],
  csvHeaders: ["export", "CSV 包含列名", "Include CSV headers"],
  csvQuote: ["export", "CSV 所有字段加引号", "Quote all CSV fields", "关闭时仍会转义分隔符、引号和换行", "Separators, quotes and newlines are always escaped"],
  csvBom: ["export", "写入 UTF-8 BOM", "Write UTF-8 BOM", "仅用于 CSV 文件，方便 Excel 识别中文", "Helps Excel detect UTF-8 in CSV files"],
  jsonIndent: ["export", "JSON 缩进", "JSON indentation"],
  commentHeaders: ["export", "Excel 优先用字段注释作表头", "Prefer comments for Excel headers", "没有注释时使用字段名，可在导出时更改", "Falls back to column names. Adjustable on export."],
  sidebarWidth: ["layout", "左侧栏宽度", "Sidebar width"],
  resultHeight: ["layout", "查询结果区高度", "Results height", "调整当前查询和新建查询", "Current and new queries"],
  processInterval: ["layout", "进程监控刷新间隔", "Process refresh interval", "仅在进程管理中手动开启自动刷新后生效", "Only when auto-refresh is enabled in Processes"],
  showSystemProcesses: ["layout", "默认显示后台和空闲进程", "Show system and idle processes", "下次打开进程管理时生效", "Applies next time you open Processes"],
  pySize: ["python", "Python 编辑字号", "Python font size"],
  pyOutputSize: ["python", "输出字号", "Output font size"],
  pyIndent: ["python", "缩进空格数", "Spaces per indent"],
  pyWrap: ["python", "长行自动换行", "Wrap long lines"],
  pyLineNumbers: ["python", "显示行号", "Line numbers"],
  pyFolding: ["python", "显示代码折叠按钮", "Show folding controls"],
  pySuggestions: ["python", "输入时自动补全提示", "Suggest while typing"],
  pyFollow: ["python", "自动滚到最新输出", "Scroll to latest output"],
  pyOutputHeight: ["python", "Python 输出区高度", "Python output height"],
  boardDensity: ["dashboard", "新建明细表密度", "New table density", "以下表格选项用于手动添加的明细表，已有组件和模板保持原样", "Table defaults apply to manually added tables. Existing widgets and templates stay unchanged."],
  boardPageSize: ["dashboard", "每页行数", "Rows per page"],
  boardFreezeHeader: ["dashboard", "冻结表头", "Freeze header"],
  boardFreezeDimensions: ["dashboard", "冻结维度列", "Freeze dimensions"],
  boardStripes: ["dashboard", "隔行底色", "Alternating rows"],
  boardGrouping: ["dashboard", "数字千位分隔符", "Thousands separators"],
  inspector: ["dashboard", "看板属性面板", "Dashboard inspector", "与看板工具栏的开关同步", "Shared with the dashboard toolbar"],
  statusBar: ["layout", "显示底部状态栏", "Show status bar"],
  toastDuration: ["layout", "消息停留时间", "Notification duration"],
  history: ["history", "记录 SQL 执行历史", "Record SQL history", "仅影响新记录。关闭后已有历史仍保留，工作区草稿照常保存。", "Only affects new entries. Existing history and workspace drafts are retained."],
  historyScope: ["history", "打开历史时的连接范围", "Initial history scope"],
  historyStatus: ["history", "打开历史时的执行状态", "Initial status filter", "仅筛选已有记录，不会删除历史", "Filters existing records without deleting them"],
  aiSampleRows: ["history", "选区交给 AI 解读的行数上限", "Selection rows for AI", "仅限手动解读表格选区，不影响其他 AI 功能", "Applies only to manual analysis of a grid selection"],
  ai: ["history", "AI 模型与服务", "AI providers and models", "在原有 AI 设置中管理模型、连接与密钥", "Manage models, connections and credentials in AI settings"],
};

export const keys = Object.keys(labels) as SettingKey[];
export function inCategory(id: Category, term: string): SettingKey[] {
  const category = categories.find(item => item.id === id)!;
  const words = term.trim().toLowerCase().split(/\s+/);
  return keys.filter(key => {
    if (labels[key][0] !== id) return false;
    const text = [category.zh, category.en, key, ...labels[key]].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}
