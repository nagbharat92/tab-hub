import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  separatorBefore?: boolean;
}

export function CardContextMenu({ items, point, title, onClose }: {
  items: ContextMenuItem[];
  point: { x: number; y: number };
  title: string;
  onClose: (restoreFocus?: boolean) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(point);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const { offsetWidth, offsetHeight } = menu;
    const margin = 8;
    const x = Math.max(margin, Math.min(point.x, window.innerWidth - offsetWidth - margin));
    const y = Math.max(margin, Math.min(point.y, window.innerHeight - offsetHeight - margin));
    setPosition({ x, y });
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [point.x, point.y]);

  useEffect(() => {
    const dismissEvents: (keyof WindowEventMap)[] = ["resize", "blur"];
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) onClose(false);
    };
    const onWindowDismiss = () => onClose(false);
    const onPointer = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("wheel", onScroll, { capture: true, passive: true });
    document.addEventListener("touchmove", onScroll, { capture: true, passive: true });
    for (const name of dismissEvents) window.addEventListener(name, onWindowDismiss);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("wheel", onScroll, true);
      document.removeEventListener("touchmove", onScroll, true);
      for (const name of dismissEvents) window.removeEventListener(name, onWindowDismiss);
    };
  }, [onClose]);

  function move(current: HTMLButtonElement, direction: 1 | -1 | "first" | "last") {
    const buttons = [...menuRef.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (!buttons.length) return;
    const index = buttons.indexOf(current);
    const next = direction === "first" ? 0 : direction === "last" ? buttons.length - 1
      : (index + direction + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return (
    <div ref={menuRef} className="card-context-menu menu" role="menu" aria-label={`Actions for ${title}`}
      style={{ left: position.x, top: position.y }}
      onKeyDown={event => {
        const current = event.target as HTMLButtonElement;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        else if (event.key === "Tab") onClose(false);
        else if (event.key === "PageDown" || event.key === "PageUp") onClose(false);
        else if (event.key === "ArrowDown") { event.preventDefault(); move(current, 1); }
        else if (event.key === "ArrowUp") { event.preventDefault(); move(current, -1); }
        else if (event.key === "Home") { event.preventDefault(); move(current, "first"); }
        else if (event.key === "End") { event.preventDefault(); move(current, "last"); }
      }}>
      {items.map(item => (
        <React.Fragment key={item.id}>
        {item.separatorBefore && <span role="separator" className="menu-separator" />}
        <button type="button" role="menuitem" className={item.danger ? "is-danger" : ""}
          onClick={() => { item.onSelect(); onClose(item.id !== "delete"); }}>
          {item.icon}<span>{item.label}</span>
        </button>
        </React.Fragment>
      ))}
    </div>
  );
}
