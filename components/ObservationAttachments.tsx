import type { ObservationAttachment } from "@/lib/observation-attachments";

// KID-2618: read-only renderer for observation attachments. The server page
// resolves private REFs to short-lived signed URLs before rendering; an
// unresolvable REF is skipped rather than shown as a broken player/link.
export default function ObservationAttachments({
  attachments,
  srcs,
}: {
  attachments: ObservationAttachment[];
  srcs: Map<string, string | null>;
}) {
  if (attachments.length === 0) return null;
  return (
    <div
      className="mt-2"
      style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}
    >
      {attachments.map((attachment, index) => {
        const src = srcs.get(attachment.ref) ?? "";
        if (!src) return null;
        if (attachment.kind === "video") {
          return (
            <video
              key={`${attachment.ref}-${index}`}
              src={src}
              controls
              playsInline
              preload="metadata"
              style={{ width: 160, height: 110, objectFit: "cover", borderRadius: 8 }}
            />
          );
        }
        if (attachment.kind === "image") {
          return (
            <a
              key={`${attachment.ref}-${index}`}
              href={src}
              target="_blank"
              rel="noreferrer"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src}
                alt={attachment.name}
                width={96}
                height={72}
                style={{ objectFit: "cover", borderRadius: 8 }}
              />
            </a>
          );
        }
        return (
          <a
            key={`${attachment.ref}-${index}`}
            href={src}
            target="_blank"
            rel="noreferrer"
            className="badge badge-gray"
          >
            📎 {attachment.name}
          </a>
        );
      })}
    </div>
  );
}
