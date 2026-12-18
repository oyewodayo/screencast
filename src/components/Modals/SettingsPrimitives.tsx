// components/Modals/SettingsPrimitives.tsx
//
// Shared, cohesive visual building blocks for every category in SettingsModal:
// tactile animated pill switches (replacing all native checkboxes), grouped rounded cards with
// subtle row dividers, aligned rows with helper subtitles, segmented controls, and uniform
// select/input classes.
import React from "react";

export const settingsSelectClass =
  "w-56 text-[13px] rounded-lg border border-neutral-200 dark:border-neutral-700/90 px-2.5 py-1.5 bg-white dark:bg-neutral-800/90 text-neutral-800 dark:text-neutral-100 shadow-[0_1px_2px_rgba(0,0,0,0.03)] focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors";

export const settingsInputClass =
  "w-56 text-[13px] rounded-lg border border-neutral-200 dark:border-neutral-700/90 px-2.5 py-1.5 bg-white dark:bg-neutral-800/90 text-neutral-800 dark:text-neutral-100 placeholder:text-neutral-400 shadow-[0_1px_2px_rgba(0,0,0,0.03)] focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors";

export const SettingsSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}> = ({ checked, onChange, disabled, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => !disabled && onChange(!checked)}
    className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900 ${
      disabled
        ? "opacity-40 cursor-not-allowed bg-neutral-300 dark:bg-neutral-700"
        : checked
        ? "cursor-pointer bg-blue-600 dark:bg-blue-500 shadow-[inset_0_1px_2px_rgba(0,0,0,0.12)]"
        : "cursor-pointer bg-neutral-300/90 dark:bg-neutral-700 hover:bg-neutral-400/80 dark:hover:bg-neutral-600"
    }`}
  >
    <span
      className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.22)] transition-transform duration-150 ${
        checked ? "translate-x-[21px]" : "translate-x-[3px]"
      }`}
    />
  </button>
);

export const SettingsSegmented = <T extends string>({
  value,
  options,
  onChange,
  disabled,
  fullWidth = false,
}: {
  value: T;
  options: { id: T; label: React.ReactNode; icon?: React.ReactNode }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  fullWidth?: boolean;
}) => (
  <div
    className={`${
      fullWidth ? "flex w-full" : "inline-flex"
    } items-center gap-0.5 p-1 rounded-xl bg-neutral-200/70 dark:bg-neutral-800/90 ring-1 ring-black/[0.04] dark:ring-white/[0.06]`}
  >
    {options.map((o) => {
      const active = value === o.id;
      return (
        <button
          key={o.id}
          type="button"
          disabled={disabled}
          onClick={() => onChange(o.id)}
          className={`${
            fullWidth ? "flex-1" : ""
          } inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[9px] text-xs font-medium transition-all duration-150 disabled:opacity-40 ${
            active
              ? "bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
              : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-100"
          }`}
        >
          {o.icon}
          <span>{o.label}</span>
        </button>
      );
    })}
  </div>
);

export const SettingsCard: React.FC<{
  title?: string;
  icon?: React.ReactNode;
  aside?: React.ReactNode;
  disabled?: boolean;
  divided?: boolean;
  padded?: boolean;
  children: React.ReactNode;
}> = ({ title, icon, aside, disabled, divided = true, padded = false, children }) => (
  <div
    className={`rounded-2xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/50 overflow-hidden transition-opacity ${
      disabled ? "opacity-45 pointer-events-none" : ""
    }`}
  >
    {(title || aside) && (
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-neutral-200/70 dark:border-neutral-800/90 bg-neutral-100/50 dark:bg-neutral-900/80">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.07em] text-neutral-500 dark:text-neutral-400">
          {icon}
          <span>{title}</span>
        </div>
        {aside}
      </div>
    )}
    <div
      className={
        padded
          ? "p-4 flex flex-col gap-3.5"
          : divided
          ? "divide-y divide-neutral-200/60 dark:divide-neutral-800/80"
          : "flex flex-col"
      }
    >
      {children}
    </div>
  </div>
);

export const SettingsRow: React.FC<{
  label: string;
  hint?: React.ReactNode;
  id?: string;
  alignTop?: boolean;
  children: React.ReactNode;
}> = ({ label, hint, id, alignTop = false, children }) => (
  <div
    id={id}
    className={`px-4 py-3 flex ${alignTop ? "items-start" : "items-center"} justify-between gap-5 scroll-mt-6`}
  >
    <div className="min-w-0 flex-1">
      <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-100 leading-snug">
        {label}
      </div>
      {hint && (
        <div className="text-[11.5px] text-neutral-500 dark:text-neutral-400 leading-relaxed mt-0.5">
          {hint}
        </div>
      )}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

export const SettingsToggleRow: React.FC<{
  label: string;
  hint?: React.ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  extraControl?: React.ReactNode;
}> = ({ label, hint, checked, onChange, disabled, extraControl }) => (
  <div
    className={`px-4 py-3 flex items-center justify-between gap-5 transition-colors ${
      disabled ? "opacity-55" : "hover:bg-white/60 dark:hover:bg-neutral-800/30"
    }`}
  >
    <button
      type="button"
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className="min-w-0 flex-1 text-left cursor-pointer disabled:cursor-not-allowed"
    >
      <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-100 leading-snug">
        {label}
      </div>
      {hint && (
        <div className="text-[11.5px] text-neutral-500 dark:text-neutral-400 leading-relaxed mt-0.5">
          {hint}
        </div>
      )}
    </button>
    <div className="shrink-0 flex items-center gap-2.5">
      {extraControl}
      <SettingsSwitch checked={checked} onChange={onChange} disabled={disabled} ariaLabel={label} />
    </div>
  </div>
);
