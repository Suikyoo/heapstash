import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type MenuItem = { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; hidden?: boolean; disabled?: boolean } | "separator";

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = items.filter((i) => i === "separator" || !i.hidden);

  useEffect(() => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
    el.querySelector<HTMLElement>("button")?.focus();
    const down = (e: MouseEvent) => { if (!el.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
      const btns = Array.from(el.querySelectorAll<HTMLElement>("button:not([disabled])"));
      const i = btns.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown") { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
      if (e.key === "ArrowUp") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
      if (e.key === "Tab") { e.preventDefault(); onClose(); }
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div ref={ref} className="menu" role="menu" style={{ left: x, top: y }} onContextMenu={(e) => e.preventDefault()}>
      {visible.map((item, i) =>
        item === "separator" ? <hr key={i} /> : (
          <button key={i} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? "danger" : ""}
            onClick={() => { onClose(); item.onSelect(); }}>
            {item.icon}<span>{item.label}</span>
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
