import { useState } from "react";
import { useAi, type AiConfig } from "./aiStore";
import type { AiInstructionScope } from "./aiTypes";
import { DEFAULT_AI_INSTRUCTIONS } from "./prompt";
import { useAiStrings } from "./strings";

export default function AiInstructionEditor() {
  const t = useAiStrings();
  const instructions = useAi(s => s.config.instructions);
  const [scope, setScope] = useState<AiInstructionScope>("chat");
  const [drafts, setDrafts] = useState<NonNullable<AiConfig["instructions"]>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const current = instructions?.[scope] ?? DEFAULT_AI_INSTRUCTIONS[scope];
  const draft = drafts[scope] ?? current;

  const save = async (reset = false) => {
    const state = useAi.getState();
    const next = { ...state.config.instructions };
    const text = draft.trim();
    if (reset || !text || text === DEFAULT_AI_INSTRUCTIONS[scope]) delete next[scope];
    else next[scope] = text;
    setSaving(true);
    setSaved(false);
    if (await state.update({ instructions: next })) {
      setDrafts(items => {
        const remaining = { ...items };
        delete remaining[scope];
        return remaining;
      });
      setSaved(true);
    }
    setSaving(false);
  };

  return <details className="ai-roles">
    <summary>{t("instructionsTitle")}</summary>
    <div className="disclosure-body">
      <div className="ai-instruction-editor">
        <select className="input" aria-label={t("instructionsTitle")} value={scope} disabled={saving}
          onChange={e => { setScope(e.target.value as AiInstructionScope); setSaved(false); }}>
          <option value="chat">{t("instructionsChat")}</option>
          <option value="inline">{t("instructionsInline")}</option>
          <option value="analysis">{t("instructionsAnalysis")}</option>
        </select>
        <textarea className="input" aria-label={t("instructionsTitle")} value={draft} disabled={saving} rows={9} spellCheck={false}
          onChange={e => { setDrafts(items => ({ ...items, [scope]: e.target.value })); setSaved(false); }} />
        <p className="ai-roles-hint">{scope === "analysis" ? t("instructionsAnalysisHint") : t("instructionsDialectHint")}</p>
        <div className="ai-detect">
          <button type="button" className="btn sm primary" disabled={saving || draft === current} onClick={() => void save()}>{t("instructionsSave")}</button>
          <button type="button" className="btn sm" disabled={saving || draft === DEFAULT_AI_INSTRUCTIONS[scope] && instructions?.[scope] === undefined}
            onClick={() => void save(true)}>{t("instructionsReset")}</button>
          {saved && <span role="status">{t("instructionsSaved")}</span>}
        </div>
      </div>
    </div>
  </details>;
}
