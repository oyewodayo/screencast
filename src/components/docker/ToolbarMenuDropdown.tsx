// components/docker/ToolbarMenuDropdown.tsx
//
// Compact labeled dropdown menu for grouping related Video Editor toolbar actions (Clip, Add, Tools)
// without sacrificing 1-click discoverability or cluttering the strip with dozens of unlabeled icons.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IoChevronDown } from "react-icons/io5";
import { useClampedPopoverPosition, type PopoverAnchor } from "../../hooks/useClampedPopoverPosition";

export interface ToolbarMenuItem {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: (anchor: PopoverAnchor) => void;
}

interface ToolbarMenuDropdownProps {
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  label: string;
  title: string;
  icon: React.ReactNode;
  hasActive?: boolean;
  items: ToolbarMenuItem[];
}

const ToolbarMenuPortal: React.FC<{
  anchor: PopoverAnchor;
  items: ToolbarMenuItem[];
  onClose: () => void;
}> = ({ anchor, items, onClose }) => {
  const { ref, position } = useClampedPopoverPosition(anchor);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, ref]);

  return createPortal(
    <div
      ref={ref}
      style={{ left: position.left, top: position.top }}
      className="fixed z-[1100] min-w-[230px] max-w-[280px] max-h-[calc(100vh-16px)] overflow-y-auto overscroll-contain rounded-xl bg-neutral-900 border border-neutral-700/80 shadow-2xl py-1.5 text-neutral-100"
    >
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.dividerBefore && <div className="my-1 border-t border-neutral-800" />}
          <button
            type="button"
            disabled={item.disabled}
            onClick={() => {
              onClose();
              requestAnimationFrame(() => item.onSelect(anchor));
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left transition-colors ${
              item.active
                ? "bg-blue-500/15 text-blue-300"
                : "text-neutral-200 hover:bg-neutral-800"
            } disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-default`}
          >
            <span className="shrink-0 flex items-center justify-center w-4 h-4 text-neutral-300">
              {item.icon}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-[12px] font-medium truncate">{item.label}</div>
              {item.hint && (
                <div className="text-[10px] text-neutral-400 truncate">{item.hint}</div>
              )}
            </div>
            {item.active && <span className="w-1.5 h-1.5 rounded-full bg-blue-400 shrink-0" />}
          </button>
        </React.Fragment>
      ))}
    </div>,
    document.body
  );
};

const ToolbarMenuDropdown: React.FC<ToolbarMenuDropdownProps> = ({
  buttonRef,
  label,
  title,
  icon,
  hasActive,
  items,
}) => {
  const internalRef = useRef<HTMLButtonElement>(null);
  const triggerRef = buttonRef ?? internalRef;
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-tool-group
        title={title}
        onClick={() => {
          if (anchor) {
            setAnchor(null);
            return;
          }
          const rect = triggerRef.current?.getBoundingClientRect();
          if (rect) setAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
        }}
        className={`shrink-0 flex items-center gap-1 h-7 px-2 rounded text-[11.5px] font-medium transition-colors ${
          anchor
            ? "bg-neutral-700 text-white"
            : hasActive
              ? "bg-neutral-800 text-blue-300 hover:bg-neutral-700"
              : "text-neutral-300 hover:bg-neutral-700 hover:text-white"
        }`}
      >
        <span className="shrink-0 flex items-center">{icon}</span>
        <span>{label}</span>
        {hasActive && !anchor && <span className="w-1.5 h-1.5 rounded-full bg-blue-400 shrink-0" />}
        <IoChevronDown size={10} className="opacity-70 shrink-0" />
      </button>
      {anchor && (
        <ToolbarMenuPortal anchor={anchor} items={items} onClose={() => setAnchor(null)} />
      )}
    </>
  );
};

export default ToolbarMenuDropdown;
