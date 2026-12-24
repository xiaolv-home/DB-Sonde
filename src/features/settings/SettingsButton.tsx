import { Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../hooks/useI18n";
import SettingsDialog from "./SettingsDialog";

export default function SettingsButton() {
  const [open, setOpen] = useState(false);
  const title = useI18n().language === "zh-CN" ? "设置" : "Settings";
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || (event.code !== "Comma" && event.key !== ",")) return;
      if (document.querySelector('dialog[open], [aria-modal="true"], .modal-backdrop')) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <>
    <button className="icon-btn" title={title + (/Mac/.test(navigator.platform) ? " (⌘,)" : " (Ctrl+,)")}
      aria-label={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Settings size={17} />
    </button>
    {open && <SettingsDialog onClose={() => setOpen(false)} />}
  </>;
}
