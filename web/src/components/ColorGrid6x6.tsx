import React, { useState, useEffect } from 'react';
import { COLOR_PALETTE_36 } from '../presets';

function hexToRgb(hex: string) {
  const clean = (hex || '#FFFFFF').replace('#', '').padEnd(6, '0').slice(0, 6);
  const n = parseInt(clean, 16);
  if (Number.isNaN(n)) return { r: 255, g: 255, b: 255 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r: number, g: number, b: number) {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

interface ColorGrid6x6Props {
  label: string;
  color: string;
  onChange: (hex: string) => void;
}

export const ColorGrid6x6: React.FC<ColorGrid6x6Props> = ({ label, color, onChange }) => {
  const [open, setOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState((color || '#FFFFFF').toUpperCase());

  useEffect(() => {
    setHexDraft((color || '#FFFFFF').toUpperCase());
  }, [color]);

  const rgb = hexToRgb(color);

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between px-2.5 py-2 bg-white border-2 border-neutral-300 rounded-xl"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-5 h-5 rounded-md border border-neutral-400 shrink-0"
            style={{ backgroundColor: color }}
          />
          <span className="text-[11px] font-black text-neutral-900 truncate">{label}</span>
        </div>
        <span className="text-[10px] font-mono font-bold text-neutral-600">
          {color.toUpperCase()}
        </span>
      </button>

      {open && (
        <div className="p-2.5 bg-white rounded-xl border-2 border-neutral-900 flex flex-col gap-2">
          <div className="grid grid-cols-6 gap-1.5">
            {COLOR_PALETTE_36.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => onChange(c)}
                style={{ backgroundColor: c }}
                className={`h-7 rounded-md border ${
                  c.toLowerCase() === color.toLowerCase()
                    ? 'border-neutral-950 ring-2 ring-neutral-950 scale-105'
                    : 'border-neutral-300'
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5 pt-1.5 border-t border-neutral-200">
            <div className="flex items-center bg-neutral-100 border border-neutral-300 rounded-lg px-2 py-1 flex-1">
              <span className="text-[10px] font-black text-neutral-500 mr-1">HEX</span>
              <input
                type="text"
                maxLength={7}
                value={hexDraft}
                onChange={(e) => {
                  const v = e.target.value.toUpperCase();
                  setHexDraft(v);
                  if (/^#[0-9A-F]{6}$/.test(v)) onChange(v);
                }}
                className="w-full bg-transparent text-[11px] font-mono font-black outline-none"
              />
            </div>
            {(['r', 'g', 'b'] as const).map((ch) => (
              <div
                key={ch}
                className="flex items-center bg-neutral-100 border border-neutral-300 rounded-lg px-1.5 py-1 w-14"
              >
                <span className="text-[9px] font-black uppercase text-neutral-500 mr-0.5">
                  {ch}
                </span>
                <input
                  type="number"
                  min={0}
                  max={255}
                  value={rgb[ch]}
                  onChange={(e) => {
                    const next = { ...rgb, [ch]: Number(e.target.value) };
                    onChange(rgbToHex(next.r, next.g, next.b));
                  }}
                  className="w-full bg-transparent text-[10px] font-mono font-black outline-none"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
