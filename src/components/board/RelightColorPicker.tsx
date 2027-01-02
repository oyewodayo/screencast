// components/board/RelightColorPicker.tsx
//
// Pro dark studio color picker tailored for Relight Studio:
// 2D HSB saturation/brightness canvas, 360° rainbow hue bar, Eyedropper, Hex + R/G/B + H/S/B
// numeric inputs, 24 curated studio swatches, and persistent user swatches ("+ Add to Swatches").

import React, { useCallback, useEffect, useRef, useState } from "react";
import { IoClose, IoEyedropOutline } from "react-icons/io5";
import { hexToHsb, hexToRgb255, hsbToHex, rgb255ToHex } from "../../handlers/relightEngine";

const PRO_SWATCH_GRID: string[] = [
  "#000000", "#4b5563", "#9ca3af", "#d1d5db", "#ffffff", "#ff2d2d", "#ff8000", "#ffea00", "#76ff03", "#00e676", "#00e5a0", "#00e5ff",
  "#0091ff", "#2563eb", "#7c3aed", "#e040fb", "#ff1f71", "#8b4513", "#ffd2a6", "#1d4e89", "#4c1d95", "#2e7d52", "#b91c1c", "#d4a017",
];

const CUSTOM_SWATCHES_STORAGE_KEY = "briefcast_relight_custom_swatches_v1";

function loadCustomSwatches(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_SWATCHES_STORAGE_KEY);
    if (!raw) return ["#ff8000", "#ffea00", "#22e57b", "#00e5ff", "#2563eb", "#e040fb", "#ff4d5a", "#fff7ed"];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((c): c is string => typeof c === "string").slice(0, 12);
  } catch {
    // ignore
  }
  return ["#ff8000", "#ffea00", "#22e57b", "#00e5ff", "#2563eb", "#e040fb", "#ff4d5a", "#fff7ed"];
}

interface RelightColorPickerProps {
  color: string;
  onChange: (hex: string) => void;
  onClose?: () => void;
}

const RelightColorPicker: React.FC<RelightColorPickerProps> = ({ color, onChange, onClose }) => {
  const initialHsb = hexToHsb(color);
  // Keep H locally so dragging into S=0 or B=0 doesn't snap Hue back to 0°!
  const [hue, setHue] = useState<number>(initialHsb.h);
  const [sat, setSat] = useState<number>(initialHsb.s);
  const [bri, setBri] = useState<number>(initialHsb.b);
  const [hexDraft, setHexDraft] = useState<string>(color.replace("#", ""));
  const [customSwatches, setCustomSwatches] = useState<string[]>(() => loadCustomSwatches());

  const svBoxRef = useRef<HTMLDivElement>(null);
  const hueBarRef = useRef<HTMLDivElement>(null);
  const dragModeRef = useRef<"sv" | "hue" | null>(null);
  const hueRef = useRef(hue);
  const satRef = useRef(sat);
  const briRef = useRef(bri);
  hueRef.current = hue;
  satRef.current = sat;
  briRef.current = bri;

  // Sync external color changes (e.g. clicking another light or preset)
  useEffect(() => {
    const next = hexToHsb(color);
    if (next.s > 2 && next.b > 2) setHue(next.h);
    setSat(next.s);
    setBri(next.b);
    setHexDraft(color.replace("#", "").toLowerCase());
  }, [color]);

  const emitHsb = useCallback(
    (h: number, s: number, b: number) => {
      const ch = Math.max(0, Math.min(359, Math.round(h)));
      const cs = Math.max(0, Math.min(100, Math.round(s)));
      const cb = Math.max(0, Math.min(100, Math.round(b)));
      setHue(ch);
      setSat(cs);
      setBri(cb);
      const hex = hsbToHex(ch, cs, cb);
      setHexDraft(hex.replace("#", ""));
      onChange(hex);
    },
    [onChange]
  );

  const updateSvFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const rect = svBoxRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      emitHsb(hueRef.current, nx * 100, (1 - ny) * 100);
    },
    [emitHsb]
  );

  const updateHueFromClient = useCallback(
    (clientX: number) => {
      const rect = hueBarRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      emitHsb(nx * 359, satRef.current, briRef.current);
    },
    [emitHsb]
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (dragModeRef.current === "sv") updateSvFromClient(e.clientX, e.clientY);
      else if (dragModeRef.current === "hue") updateHueFromClient(e.clientX);
    };
    const onUp = () => {
      dragModeRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [updateSvFromClient, updateHueFromClient]);

  const [r255, g255, b255] = hexToRgb255(color);
  const pureHueHex = hsbToHex(hue, 100, 100);

  const handleRgbEdit = (ch: 0 | 1 | 2, raw: string) => {
    const n = parseInt(raw, 10);
    if (Number.isNaN(n)) return;
    const clamped = Math.max(0, Math.min(255, n));
    const rgb: [number, number, number] = [r255, g255, b255];
    rgb[ch] = clamped;
    onChange(rgb255ToHex(rgb[0], rgb[1], rgb[2]));
  };

  const handleEyedropper = async () => {
    const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
    if (!EyeDropperCtor) return;
    try {
      const res = await new EyeDropperCtor().open();
      if (res?.sRGBHex) onChange(res.sRGBHex);
    } catch {
      // user cancelled
    }
  };

  const handleAddSwatch = () => {
    const clean = color.toLowerCase();
    const next = [clean, ...customSwatches.filter((c) => c.toLowerCase() !== clean)].slice(0, 12);
    setCustomSwatches(next);
    try {
      localStorage.setItem(CUSTOM_SWATCHES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className="flex flex-col gap-2.5 p-2.5 rounded-xl bg-[#1d1e23] border border-white/[0.12] shadow-[0_20px_56px_rgba(0,0,0,0.82)] select-none"
    >
      {onClose && (
        <div className="flex items-center justify-between -mt-0.5 -mb-1">
          <span className="text-[10.5px] font-medium text-neutral-400">Light Color</span>
          <button
            type="button"
            onClick={onClose}
            title="Close color picker (Esc)"
            className="w-5 h-5 rounded flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/[0.1] transition-colors"
          >
            <IoClose size={13} />
          </button>
        </div>
      )}
      {/* 2D Saturation x Brightness Spectrum Field */}
      <div
        ref={svBoxRef}
        onPointerDown={(e) => {
          e.preventDefault();
          dragModeRef.current = "sv";
          updateSvFromClient(e.clientX, e.clientY);
        }}
        className="relative w-full h-[142px] rounded-md overflow-hidden cursor-crosshair ring-1 ring-white/[0.08]"
        style={{ backgroundColor: pureHueHex }}
      >
        <div className="absolute inset-0" style={{ background: "linear-gradient(to right, #ffffff, transparent)" }} />
        <div className="absolute inset-0" style={{ background: "linear-gradient(to top, #000000, transparent)" }} />
        <div
          className="pointer-events-none absolute w-3.5 h-3.5 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.65)]"
          style={{
            left: `${sat}%`,
            top: `${100 - bri}%`,
            transform: "translate(-50%, -50%)",
          }}
        />
      </div>

      {/* 360° Hue Spectrum Slider */}
      <div
        ref={hueBarRef}
        onPointerDown={(e) => {
          e.preventDefault();
          dragModeRef.current = "hue";
          updateHueFromClient(e.clientX);
        }}
        className="relative w-full h-3 rounded-full cursor-pointer ring-1 ring-white/[0.1]"
        style={{
          background:
            "linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
        }}
      >
        <div
          className="pointer-events-none absolute top-1/2 w-3.5 h-3.5 rounded-full bg-white border border-black/50 shadow"
          style={{
            left: `${(hue / 359) * 100}%`,
            transform: "translate(-50%, -50%)",
          }}
        />
      </div>

      {/* Active Swatch + Eyedropper + Hex + R G B */}
      <div className="flex items-center gap-1.5">
        <div className="relative shrink-0 flex items-center gap-1">
          <div
            className="w-7 h-6 rounded border border-white/15"
            style={{ backgroundColor: color }}
          />
          {"EyeDropper" in window && (
            <button
              type="button"
              onClick={() => void handleEyedropper()}
              title="Pick color from screen"
              className="w-6 h-6 rounded bg-[#27282f] hover:bg-[#32343d] border border-white/[0.08] flex items-center justify-center text-neutral-300 hover:text-white transition-colors"
            >
              <IoEyedropOutline size={12} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 bg-[#141519] border border-white/[0.08] rounded px-1.5 h-6 w-[66px]">
          <span className="text-[10px] text-neutral-500">#</span>
          <input
            type="text"
            value={hexDraft}
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-9a-fA-F]/g, "").slice(0, 6);
              setHexDraft(v);
              if (v.length === 6) onChange(`#${v}`);
            }}
            className="w-full bg-transparent text-[10.5px] font-mono text-neutral-200 outline-none"
          />
        </div>
        {(["R", "G", "B"] as const).map((lbl, idx) => (
          <label
            key={lbl}
            className="flex-1 flex items-center gap-0.5 bg-[#141519] border border-white/[0.08] rounded px-1 h-6 min-w-0"
          >
            <span className="text-[9.5px] text-neutral-500">{lbl}</span>
            <input
              type="number"
              min={0}
              max={255}
              value={idx === 0 ? r255 : idx === 1 ? g255 : b255}
              onChange={(e) => handleRgbEdit(idx as 0 | 1 | 2, e.target.value)}
              className="w-full bg-transparent text-[10.5px] font-mono tabular-nums text-right text-neutral-200 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
          </label>
        ))}
      </div>

      {/* HSB Readout & Live Edit Row */}
      <div className="flex items-center gap-1.5">
        <span className="text-[10px] font-medium text-neutral-500 w-7 shrink-0">HSB</span>
        <label className="flex-1 flex items-center justify-between bg-[#141519] border border-white/[0.08] rounded px-1.5 h-6">
          <span className="text-[9.5px] text-neutral-500">H</span>
          <input
            type="number"
            min={0}
            max={359}
            value={hue}
            onChange={(e) => emitHsb(Number(e.target.value), sat, bri)}
            className="w-9 bg-transparent text-[10.5px] font-mono tabular-nums text-right text-neutral-200 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-[9.5px] text-neutral-500">°</span>
        </label>
        <label className="flex-1 flex items-center justify-between bg-[#141519] border border-white/[0.08] rounded px-1.5 h-6">
          <span className="text-[9.5px] text-neutral-500">S</span>
          <input
            type="number"
            min={0}
            max={100}
            value={sat}
            onChange={(e) => emitHsb(hue, Number(e.target.value), bri)}
            className="w-8 bg-transparent text-[10.5px] font-mono tabular-nums text-right text-neutral-200 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-[9.5px] text-neutral-500">%</span>
        </label>
        <label className="flex-1 flex items-center justify-between bg-[#141519] border border-white/[0.08] rounded px-1.5 h-6">
          <span className="text-[9.5px] text-neutral-500">B</span>
          <input
            type="number"
            min={0}
            max={100}
            value={bri}
            onChange={(e) => emitHsb(hue, sat, Number(e.target.value))}
            className="w-8 bg-transparent text-[10.5px] font-mono tabular-nums text-right text-neutral-200 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-[9.5px] text-neutral-500">%</span>
        </label>
      </div>

      {/* 24-Color Studio Swatch Grid */}
      <div className="grid grid-cols-12 gap-1 pt-0.5">
        {PRO_SWATCH_GRID.map((sw) => (
          <button
            key={sw}
            type="button"
            title={sw.toUpperCase()}
            onClick={() => onChange(sw)}
            className={`aspect-square rounded-[3px] border transition-transform hover:scale-110 ${
              color.toLowerCase() === sw.toLowerCase() ? "border-white ring-1 ring-white/80" : "border-white/10"
            }`}
            style={{ backgroundColor: sw }}
          />
        ))}
      </div>

      {/* Add to Swatches + Custom Swatch Strip */}
      <button
        type="button"
        onClick={handleAddSwatch}
        className="w-full h-6 rounded-md bg-[#26272e] hover:bg-[#30323b] border border-white/[0.08] text-[10.5px] font-medium text-neutral-300 hover:text-white transition-colors"
      >
        + Add to Swatches
      </button>

      {customSwatches.length > 0 && (
        <div className="flex items-center gap-1 flex-wrap">
          {customSwatches.map((sw) => (
            <button
              key={sw}
              type="button"
              title={sw.toUpperCase()}
              onClick={() => onChange(sw)}
              className={`w-4 h-4 rounded-[3px] border transition-transform hover:scale-110 ${
                color.toLowerCase() === sw.toLowerCase() ? "border-white" : "border-white/15"
              }`}
              style={{ backgroundColor: sw }}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default RelightColorPicker;
