"use client";

import { useState } from "react";
import { clampLongText, LONG_TEXT_DISPLAY_LIMIT } from "@/lib/text-clamp";

export type ExpandableTextProps = {
  text: string;
  className?: string;
  limit?: number;
  seeMore: string;
  seeLess: string;
  dir?: "auto" | "ltr" | "rtl";
  defaultExpanded?: boolean;
};

export default function ExpandableText({
  text,
  className,
  limit = LONG_TEXT_DISPLAY_LIMIT,
  seeMore,
  seeLess,
  dir = "auto",
  defaultExpanded = false,
}: ExpandableTextProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const value = String(text ?? "");
  const { clamped, truncated } = clampLongText(value, limit);
  if (!truncated) {
    return (
      <p className={className} dir={dir}>
        {value}
      </p>
    );
  }
  return (
    <>
      <p className={className} dir={dir}>
        {expanded ? value : clamped}
      </p>
      <button
        type="button"
        className="small"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        style={{
          background: "none",
          border: "none",
          padding: 0,
          cursor: "pointer",
          color: "var(--brand-primary)",
          fontWeight: 600,
        }}
      >
        {expanded ? seeLess : seeMore}
      </button>
    </>
  );
}
