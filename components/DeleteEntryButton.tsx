"use client";

import { useFormStatus } from "react-dom";

// KID-2549/KID-2553: small trash affordance on a log entry. The confirm step
// keeps a single click from deleting a real entry; the server action re-checks
// the role and day rules, so this button is only an affordance, not
// authorization.
export default function DeleteEntryButton({
  label,
  confirmText,
}: {
  label: string;
  confirmText: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      className="btn btn-ghost small"
      type="submit"
      disabled={pending}
      aria-label={label}
      title={label}
      onClick={(event) => {
        if (!window.confirm(confirmText)) event.preventDefault();
      }}
      style={{ padding: "4px 6px", lineHeight: 0 }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 6h18" />
        <path d="M8 6V4h8v2" />
        <path d="M19 6l-1 14H6L5 6" />
        <path d="M10 11v6M14 11v6" />
      </svg>
    </button>
  );
}
