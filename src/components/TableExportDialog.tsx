import { usePreferences } from "../store/preferences";
import { useDismissTransition } from "../hooks/useDismissTransition";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Download, FileSpreadsheet, Loader2, Plus, Search, X } from "lucide-react";
import { useI18n } from "../hooks/useI18n";
import { exportWhere, FILTER_OPERATORS, needsFilterValue, type ExportFilter, type TableExportSelection } from "../lib/tableExport";
import type { ColumnMeta, DbKind } from "../types";
import "./TableExportDialog.css";

type ExportColumn = ColumnMeta & { comment?: string };
type FilterRow = ExportFilter & { id: number };

interface Props {
  table: string;
  columns: ExportColumn[];
  kind?: DbKind;
  initialWhere: string;
  busy: boolean;
  onExport: (selection: TableExportSelection) => Promise<string | undefined>;
  onClose: () => void;
}

export default function TableExportDialog({ table, columns, kind, initialWhere, busy, onExport, onClose }: Props) {
  const { t } = useI18n();
  const titleId = useId();
  const { ref: dialog, closing, dismiss } = useDismissTransition<HTMLDialogElement>(onClose);
  const nextId = useRef(0);
  const [selected, setSelected] = useState(() => new Set(columns.map(c => c.name)));
  const [search, setSearch] = useState("");
  const [commentHeaders, setCommentHeaders] = useState(() => usePreferences.getState().commentHeaders);
  const [includeCurrent, setIncludeCurrent] = useState(true);
  const [filters, setFilters] = useState<FilterRow[]>([]);
  const [feedback, setFeedback] = useState("");
  const term = search.trim().toLowerCase();
  const visible = columns.filter(c => c.name.toLowerCase().includes(term) || c.comment?.toLowerCase().includes(term));
  const picked = columns.filter(c => selected.has(c.name));

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, [dialog]);

  function select(items: ExportColumn[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const { name } of items) {
        if (checked) next.add(name);
        else next.delete(name);
      }
      return next;
    });
  }

  function updateFilter(id: number, patch: Partial<ExportFilter>) {
    setFilters(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row));
  }

  async function submit() {
    if (busy || !picked.length) return;
    setFeedback("");
    try {
      const problem = await onExport({
        fields: picked.map(c => ({ name: c.name, header: (commentHeaders && c.comment) || c.name })),
        where: exportWhere(kind, includeCurrent ? initialWhere : "", filters),
      });
      if (problem) setFeedback(problem);
      else onClose();
    } catch (error) {
      setFeedback(String(error));
    }
  }

  return (
    <dialog ref={dialog} inert={closing} className="modal table-export-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
      <form onChange={() => setFeedback("")} onSubmit={event => { event.preventDefault(); void submit(); }}>
        <header className="modal-head">
          <FileSpreadsheet className="export-file-mark" size={25} />
          <div><h3 id={titleId}>{t("query.exportXlsx")}</h3><code title={table}>{table}</code></div>
          <button className="icon-btn" type="button" aria-label={t("action.close")} disabled={busy} onClick={dismiss}><X size={17} /></button>
        </header>
        <fieldset className="modal-body" disabled={busy}>
          <section>
            <div className="export-section-head">
              <h4>{t("export.fields")}</h4>
              <span>{picked.length} / {columns.length}</span>
              <div className="export-field-actions">
                <button type="button" className="btn ghost sm" onClick={() => select(visible, true)}>{t(term ? "export.selectMatches" : "export.selectAll")}</button>
                <button type="button" className="btn ghost sm" onClick={() => select(visible, false)}>{t(term ? "export.clearMatches" : "export.clear")}</button>
              </div>
            </div>
            <div className="export-picker">
              <label className="export-search">
                <Search size={15} /><input autoFocus type="search" value={search} aria-label={t("export.search")}
                  onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
                  placeholder={t("export.search")} onChange={e => setSearch(e.target.value)} />
              </label>
              <div className="export-field-list">
                {visible.map(c => (
                  <label key={c.name} title={c.comment ? `${c.name} · ${c.comment}` : c.name}>
                    <input type="checkbox" checked={selected.has(c.name)} onChange={e => select([c], e.target.checked)} />
                    <code>{c.name}</code><span>{c.comment}</span>
                  </label>
                ))}
                {!visible.length && <p className="muted">{t("export.noMatches")}</p>}
              </div>
            </div>
          </section>
          <section>
            <label className="export-header-mode"><strong>{t("export.header")}</strong>
              <select className="select" value={commentHeaders ? "comment" : "name"} onChange={e => setCommentHeaders(e.target.value === "comment")}>
                <option value="name">{t("export.name")}</option><option value="comment">{t("export.comment")}</option>
              </select>
            </label>
            {commentHeaders && <p className="export-note">{t("export.commentFallback")}</p>}
          </section>
          <section>
            <div className="export-section-head">
              <h4>{t("export.rowFilter")}</h4>
              <button className="btn ghost sm" type="button" onClick={() => {
                const row = { id: nextId.current++, column: columns[0], op: "=" as const, value: "" };
                setFilters(rows => [...rows, row]);
              }}><Plus size={14} />{t("export.addFilter")}</button>
            </div>
            {initialWhere && <label className="export-current-filter"><input type="checkbox" checked={includeCurrent} onChange={e => setIncludeCurrent(e.target.checked)} />
              {t("export.currentFilter")} <code>{initialWhere}</code></label>}
            {filters.map(row => (
              <div className="export-filter-row" key={row.id}>
                <select className="select" aria-label={t("export.field")} value={row.column.name}
                  onChange={e => updateFilter(row.id, { column: columns.find(c => c.name === e.target.value)! })}>
                  {columns.map(c => <option key={c.name} value={c.name}>{c.name}{c.comment && ` · ${c.comment}`}</option>)}
                </select>
                <select className="select" aria-label={t("export.operator")} value={row.op}
                  onChange={e => updateFilter(row.id, { op: e.target.value as ExportFilter["op"] })}>
                  {FILTER_OPERATORS.map(op => <option key={op}>{op}</option>)}
                </select>
                {needsFilterValue(row.op) && <input className="input" required aria-label={t("export.value")} placeholder={row.op === "LIKE" ? "%…%" : t("export.value")}
                  value={row.value} onChange={e => updateFilter(row.id, { value: e.target.value })} />}
                <button className="icon-btn" type="button" aria-label={t("grid.removeFilter")}
                  onClick={() => setFilters(rows => rows.filter(item => item.id !== row.id))}><X size={14} /></button>
              </div>
            ))}
            <p className="export-note">{filters.length || (includeCurrent && initialWhere) ? t("export.filterScope") : t("export.allRows")}</p>
          </section>
          {feedback && <p className="export-feedback" role="alert">{feedback}</p>}
        </fieldset>
        <footer className="modal-foot">
          <button type="button" className="btn" disabled={busy} onClick={dismiss}>{t("action.cancel")}</button>
          <button className="btn primary" disabled={!picked.length || busy}>
            {busy ? <Loader2 size={15} className="spin" /> : <Download size={15} />}{t("query.exportXlsx")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
