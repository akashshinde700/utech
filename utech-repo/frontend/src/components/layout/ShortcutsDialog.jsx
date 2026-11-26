import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

// A real, discoverable keyboard-shortcut reference. `?` opens this dialog;
// it is deliberately separate from quick navigation (`Ctrl/⌘ ⇧ K` and `/`).
const SHORTCUTS = [
  { keys: ['Ctrl/⌘', '⇧', 'K'], label: 'Search pages and actions' },
  { keys: ['/'], label: 'Open page search' },
  { keys: ['?'], label: 'Show this shortcut list' },
  { keys: ['Esc'], label: 'Close dialog, drawer or menu' },
  { keys: ['↑', '↓'], label: 'Move through search results' },
  { keys: ['Enter'], label: 'Open highlighted result' },
];

export default function ShortcutsDialog({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="no-print fixed inset-0 z-[110] grid place-items-center bg-slate-950/45 p-3 backdrop-blur-[2px] [padding-bottom:max(0.75rem,env(safe-area-inset-bottom))] sm:p-6"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="no-print w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl animate-scale-in"
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <Keyboard className="h-5 w-5 text-brand-600" aria-hidden="true" />
            <h2 id="shortcuts-title" className="text-sm font-bold text-slate-900">Keyboard shortcuts</h2>
          </div>
          <button type="button" aria-label="Close keyboard shortcuts" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>
        <ul className="divide-y divide-slate-100 px-5 py-2">
          {SHORTCUTS.map((shortcut) => (
            <li key={shortcut.label + shortcut.keys.join('')} className="flex items-center justify-between gap-4 py-3 text-sm text-slate-700">
              <span className="min-w-0">{shortcut.label}</span>
              <span className="flex shrink-0 items-center gap-1">
                {shortcut.keys.map((key) => (
                  <kbd key={key} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">{key}</kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <footer className="bg-slate-50/80 px-5 py-3 text-xs text-slate-500">Available on desktop and tablet with a keyboard. Press Esc to close.</footer>
      </section>
    </div>
  );
}
