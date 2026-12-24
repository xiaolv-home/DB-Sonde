import { usePreferenceFields } from "../hooks/usePreferenceFields";
import { useLayoutEffect, useMemo, useRef } from "react";
import CodeMirror from "@uiw/react-codemirror";
import {
  sql,
  MySQL,
  PostgreSQL,
  SQLite,
  MariaSQL,
  PLSQL,
  StandardSQL,
  SQLDialect,
  schemaCompletionSource,
  keywordCompletionSource,
} from "@codemirror/lang-sql";
import { EditorView, highlightWhitespace, highlightTrailingWhitespace, keymap } from "@codemirror/view";
import { EditorState, Prec } from "@codemirror/state";
import { syntaxHighlighting } from "@codemirror/language";
import {
  autocompletion,
  completionKeymap,
  type CompletionSource,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { editorTheme, highlight } from "./codeEditorTheme";
import type { DbKind } from "../types";
import type { CompletionCatalog } from "../types";
import type { SQLNamespace } from "@codemirror/lang-sql";
import { keywordUpperEdits, type Edit } from "../lib/keywordCase";
import { sqlPunctuationInput } from "./sqlPunctuationInput";
import { editorKit } from "./editorKit";

// @uiw 通过引用判断是否重配编辑器。普通输入只更新 value。
const SQL_BASIC_SETUP = {
  // SQL 补全和快捷键由下面的 extensions 提供。
  autocompletion: false,
  // 用我们自己的查找 / 替换条(editorSearch),不要 CodeMirror 自带的英文面板
  searchKeymap: false,
  indentOnInput: true,
};

/** As you type or paste, fold SQL *keywords* to upper case once each word is
 *  finished — identifiers (table/column names) are left exactly as written. */
function keywordUpperCase(dialect: SQLDialect, kind: DbKind | undefined) {
  const words =
    (dialect as unknown as { dialect?: { words?: Record<string, unknown> } }).dialect?.words ?? {};
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    if (!tr.isUserEvent("input.type") && !tr.isUserEvent("input.paste")) return tr;
    const pasted = tr.isUserEvent("input.paste");
    const edits: Edit[] = [];
    tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
      edits.push(...keywordUpperEdits(tr.newDoc, fromB, toB, words, kind, pasted));
    });
    if (!edits.length) return tr;
    return [tr, { changes: edits, sequential: true }];
  });
}

/** Flatten a CodeMirror SQL namespace into a plain table→columns map, so we can
 *  offer unprefixed column completions for whatever tables a statement uses. */
function flattenTables(schema: SQLNamespace | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const visit = (ns: SQLNamespace) => {
    for (const [name, val] of Object.entries(ns as Record<string, unknown>)) {
      if (Array.isArray(val)) out[name] = val as string[];
      else if (val && typeof val === "object") visit(val as SQLNamespace);
    }
  };
  if (schema) visit(schema);
  return out;
}

/** DbKind → CodeMirror 的 SQL 方言对象。跟 lib/databaseDialect 的 dialectFor
 *  不是一回事(那个给的是建 SQL 用的语法约定),所以名字分开。 */
function codeMirrorDialect(kind?: DbKind) {
  switch (kind) {
    case "mysql":
      return MySQL;
    case "mariadb":
      return MariaSQL;
    case "postgres":
      return PostgreSQL;
    case "sqlite":
      return SQLite;
    case "oracle":
      return PLSQL;
    default:
      return StandardSQL;
  }
}

export interface EditorAiContext {
  x: number;
  y: number;
  selection: string;
  fullText: string;
  /** Replace the current selection (or insert at the caret when none). */
  replace: (text: string) => void;
  /** Insert at the caret. */
  insert: (text: string) => void;
}

interface Props {
  value: string;
  kind?: DbKind;
  catalog?: CompletionCatalog;
  onChange: (v: string) => void;
  onSelectionChange: (sql: string) => void;
  onRun: () => void;
  /** Right-click in the editor to summon the inline AI popover. */
  onAiInvoke?: (ctx: EditorAiContext) => void;
}

export default function SqlEditor({
  value,
  kind,
  catalog,
  onChange,
  onSelectionChange,
  onRun,
  onAiInvoke,
}: Props) {
  const viewRef = useRef<EditorView | null>(null);
  /* 执行和选区回调放进 ref,不进 extensions 的依赖。
     父组件传进来的是内联箭头函数(每次渲染都是新的),列进依赖的话
     **每一次父组件重渲染都会重算 extensions**,而 @uiw/react-codemirror 看到
     新数组就会把整个编辑器重新配置一遍(reconfigure)。
     编辑器配置跟"谁来处理回车"无关,不该因为一个函数换了身份就重来。 */
  const handlers = useRef({ onRun, onSelectionChange });
  handlers.current = { onRun, onSelectionChange };

  const {
    lineNumbers, activeLine, indent, wrap, uppercase, punctuation, suggestions, sqlSize, sqlFont,
    sqlLineHeight, sqlFolding, bracketMatch, autoPairs, matchSelection, whitespace,
  } = usePreferenceFields(
    "lineNumbers", "activeLine", "indent", "wrap", "uppercase", "punctuation", "suggestions", "sqlSize", "sqlFont",
    "sqlLineHeight", "sqlFolding", "bracketMatch", "autoPairs", "matchSelection", "whitespace",
  );
  useLayoutEffect(() => { viewRef.current?.requestMeasure(); }, [sqlSize, sqlFont, sqlLineHeight]);
  const basicSetup = useMemo(() => ({
    ...SQL_BASIC_SETUP, lineNumbers, highlightActiveLine: activeLine,
    highlightActiveLineGutter: lineNumbers && activeLine, tabSize: indent,
    foldGutter: sqlFolding, bracketMatching: bracketMatch, highlightSelectionMatches: matchSelection,
    closeBrackets: autoPairs, closeBracketsKeymap: autoPairs,
  }), [lineNumbers, activeLine, indent, sqlFolding, bracketMatch, matchSelection, autoPairs]);
  const extensions = useMemo(
    () => {
      const dialect = codeMirrorDialect(kind);
      const schemaSource = schemaCompletionSource({
        dialect,
        schema: catalog?.schema as SQLNamespace | undefined,
        defaultSchema: catalog?.defaultSchema,
      });
      // Rank schema objects (tables/columns) above SQL keywords, the way
      // DBeaver does — so after FROM you see `demo_sales`, not `DATA`/`DATE`.
      // Needed because auto-uppercasing the typed prefix hands keywords a
      // case-match bonus that would otherwise bury the (lower-case) table names.
      const bump = (r: CompletionResult | null): CompletionResult | null =>
        r ? { ...r, options: r.options.map((o) => ({ ...o, boost: (o.boost ?? 0) + 50 })) } : null;
      const boostedSchema: CompletionSource = (ctx) => {
        const r = schemaSource(ctx);
        return r && "then" in r ? (r as Promise<CompletionResult | null>).then(bump) : bump(r as CompletionResult | null);
      };
      // DBeaver-style: complete *unprefixed* columns from whatever tables the
      // current statement references (lang-sql only does this for a single
      // `defaultTable`). We surface columns of every catalog table named in the
      // statement, ranked above keywords.
      const tableCols = flattenTables(catalog?.schema as SQLNamespace | undefined);
      const tableNames = Object.keys(tableCols);
      const fromColumns: CompletionSource = (ctx) => {
        const word = ctx.matchBefore(/[A-Za-z_]\w*/);
        const at = word ? word.from : ctx.pos;
        if (at > 0 && ctx.state.sliceDoc(at - 1, at) === ".") return null; // qualified — handled by schema source
        if (!word && !ctx.explicit) return null;
        const doc = ctx.state.doc.toString();
        const start = doc.lastIndexOf(";", ctx.pos - 1) + 1;
        const semi = doc.indexOf(";", ctx.pos);
        const stmt = doc.slice(start, semi < 0 ? doc.length : semi);
        // Words used in this statement — cheap lookup instead of a regex per table.
        const used = new Set((stmt.toLowerCase().match(/[a-z_]\w*/g) ?? []));
        const seen = new Set<string>();
        const options = [] as { label: string; type: string; boost: number }[];
        for (const name of tableNames) {
          if (!used.has(name.toLowerCase())) continue;
          for (const col of tableCols[name]) {
            if (seen.has(col)) continue;
            seen.add(col);
            options.push({ label: col, type: "property", boost: 60 });
          }
        }
        return options.length ? { from: at, options, validFor: /^\w*$/ } : null;
      };
      return [
        sql({ dialect, upperCaseKeywords: true }),
        // Prec.highest so our override wins over the editor's default completion
        // config; tables/columns (boosted) rank above keywords, DBeaver-style.
        Prec.highest(
          autocompletion({ activateOnTyping: suggestions, override: [fromColumns, boostedSchema, keywordCompletionSource(dialect, true)] }),
        ),
        uppercase ? keywordUpperCase(dialect, kind) : [],
        punctuation ? sqlPunctuationInput(kind, autoPairs) : [],
        whitespace === "all" ? highlightWhitespace() : whitespace === "trailing" ? highlightTrailingWhitespace() : [],
        editorTheme,
        syntaxHighlighting(highlight),
        wrap ? EditorView.lineWrapping : [],
        editorKit(),
        EditorView.updateListener.of((update) => {
          if (!update.selectionSet && !update.docChanged) return;
          const range = update.state.selection.main;
          handlers.current.onSelectionChange(range.empty ? "" : update.state.sliceDoc(range.from, range.to));
        }),
        Prec.highest(
          keymap.of([
            { key: "Mod-Enter", preventDefault: true, run: () => (handlers.current.onRun(), true) },
            { key: "Shift-Mod-Enter", preventDefault: true, run: () => (handlers.current.onRun(), true) },
            ...completionKeymap,
          ]),
        ),
      ];
    },
    [catalog, kind, uppercase, punctuation, suggestions, wrap, autoPairs, whitespace],
  );

  const onContextMenu = (e: React.MouseEvent) => {
    const view = viewRef.current;
    if (!view || !onAiInvoke) return;
    e.preventDefault();
    const sel = view.state.selection.main;
    const selection = view.state.sliceDoc(sel.from, sel.to);
    const replace = (text: string) => {
      const range = view.state.selection.main;
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: text },
        selection: { anchor: range.from + text.length },
      });
      view.focus();
    };
    const insert = (text: string) => {
      const pos = view.state.selection.main.head;
      view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } });
      view.focus();
    };
    onAiInvoke({ x: e.clientX, y: e.clientY, selection, fullText: view.state.doc.toString(), replace, insert });
  };

  return (
    <div className="cm-host sql-editor" onContextMenu={onContextMenu}>
      <CodeMirror
        value={value}
        theme="none"
        height="100%"
        // @uiw wraps the editor in a <div class="cm-theme-*">; without an
        // explicit height it grows to fit the content, so `.cm-editor{height:100%}`
        // resolves against an auto-height parent and the editor never scrolls.
        style={{ height: "100%", minHeight: 0 }}
        extensions={extensions}
        onChange={onChange}
        onCreateEditor={(view) => {
          viewRef.current = view;
        }}
        basicSetup={basicSetup}
      />
    </div>
  );
}
