import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export const editorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--canvas)",
    color: "var(--text)",
    height: "100%",
  },
  ".cm-content": {
    caretColor: "var(--accent)",
    padding: "var(--code-vertical-padding, 13px) 0",
    lineHeight: "var(--code-line-height, 1.65)",
  },
  ".cm-line": { padding: "0 var(--code-line-padding, 12px)" },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
    borderLeftWidth: "var(--code-caret-width, 1px)",
    marginLeft: "var(--code-caret-offset, 0px)",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    {
      backgroundColor: "var(--sel)",
    },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--surface-2) 55%, transparent)" },
  ".cm-gutters": {
    backgroundColor: "var(--gutter)",
    color: "var(--text-3)",
    border: "none",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLineGutter": { backgroundColor: "var(--surface-2)" },
  ".cm-tooltip": {
    backgroundColor: "var(--surface-3)",
    border: "1px solid var(--border-2)",
    borderRadius: "var(--radius)",
    boxShadow: "var(--shadow)",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-ink)",
  },
  ".cm-tooltip-autocomplete ul li": { padding: "3px 8px" },
});

export const highlight = HighlightStyle.define([
  {
    tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword],
    color: "var(--syn-keyword)",
    fontWeight: "600",
  },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-string)" },
  { tag: [t.number, t.integer, t.float], color: "var(--syn-number)" },
  { tag: [t.bool, t.null, t.atom], color: "var(--syn-number)", fontWeight: "600" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
    color: "var(--syn-func)",
  },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--syn-type)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  {
    tag: [t.operator, t.compareOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator],
    color: "var(--syn-operator)",
  },
  { tag: [t.punctuation, t.separator, t.paren, t.bracket, t.squareBracket], color: "var(--syn-punct)" },
  { tag: [t.variableName, t.propertyName, t.labelName, t.name], color: "var(--syn-variable)" },
]);
