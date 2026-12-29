"use client";

import { useState, useTransition } from "react";
import { tr, type Dict } from "@/lib/i18n";

// KID-2590 fix: shared in-place status control for the admin/operations
// screens (billing, supplies, support inbox, form responses). The action is
// called with inline=1 so a status change returns a result instead of
// redirecting to the same page.
export default function InlineSelectForm({
  action,
  hiddenFields,
  name = "status",
  options,
  defaultValue,
  submitLabel,
  dict,
  className,
  style,
  selectClassName = "select small",
  selectStyle,
  buttonClassName = "btn btn-ghost small",
  buttonStyle,
  selectAriaLabel,
}: {
  action: (formData: FormData) => Promise<unknown>;
  hiddenFields: Record<string, string>;
  name?: string;
  options: Array<{ value: string; label: string }>;
  defaultValue: string;
  submitLabel: string;
  dict: Dict;
  className?: string;
  style?: React.CSSProperties;
  selectClassName?: string;
  selectStyle?: React.CSSProperties;
  buttonClassName?: string;
  buttonStyle?: React.CSSProperties;
  selectAriaLabel?: string;
}) {
  const [pending, start] = useTransition();
  const [value, setValue] = useState(defaultValue);
  const [result, setResult] = useState<"idle" | "saved" | "error">("idle");

  return (
    <form
      className={className}
      style={style}
      action={(fd) => {
        start(async () => {
          setResult("idle");
          for (const [key, val] of Object.entries(hiddenFields)) fd.set(key, val);
          fd.set("inline", "1");
          try {
            const res = (await action(fd)) as { ok?: boolean; status?: string } | undefined;
            if (res && res.ok === false) {
              setResult("error");
              return;
            }
            if (res && typeof res.status === "string") setValue(res.status);
            setResult("saved");
          } catch (err) {
            console.error("Inline status update failed:", err);
            setResult("error");
          }
        });
      }}
    >
      {Object.entries(hiddenFields).map(([key, val]) => (
        <input key={key} type="hidden" name={key} value={val} />
      ))}
      <select
        className={selectClassName}
        name={name}
        value={value}
        aria-label={selectAriaLabel}
        disabled={pending}
        style={selectStyle}
        onChange={(event) => {
          setValue(event.target.value);
          setResult("idle");
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <button className={buttonClassName} style={buttonStyle} type="submit" disabled={pending}>
        {pending ? tr(dict, "common.saving") : submitLabel}
      </button>
      {result === "saved" && (
        <span role="status" className="small" style={{ color: "#047857", fontWeight: 600 }}>
          {tr(dict, "common.saved")}
        </span>
      )}
      {result === "error" && (
        <span role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {tr(dict, "common.saveFailed")}
        </span>
      )}
    </form>
  );
}
