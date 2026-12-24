// KID-2618: observation attachments — private media/storage refs stored as a
// JSON array on learning_observation.attachments. Shared by the server action
// (write) and the staff/parent learning views (read + signed rendering).

export type ObservationAttachmentKind = "image" | "video" | "pdf" | "file";

export type ObservationAttachment = {
  ref: string;
  name: string;
  kind: ObservationAttachmentKind;
};

export function observationAttachmentKind(
  contentType: string | undefined | null
): ObservationAttachmentKind {
  const type = String(contentType ?? "").toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type === "application/pdf") return "pdf";
  return "file";
}

export function parseObservationAttachments(raw: unknown): ObservationAttachment[] {
  if (raw === null || raw === undefined || raw === "") return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out: ObservationAttachment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const ref = String(rec.ref ?? "").trim();
    if (!ref) continue;
    const rawKind = String(rec.kind ?? "");
    const kind: ObservationAttachmentKind =
      rawKind === "image" || rawKind === "video" || rawKind === "pdf" ? rawKind : "file";
    const name = String(rec.name ?? "").trim() || "attachment";
    out.push({ ref, name, kind });
  }
  return out;
}

export function serializeObservationAttachments(
  attachments: ObservationAttachment[] | undefined
): string | null {
  if (!attachments || attachments.length === 0) return null;
  const clean = attachments
    .map((a) => ({
      ref: String(a.ref ?? "").trim(),
      name: String(a.name ?? "").trim() || "attachment",
      kind: a.kind,
    }))
    .filter((a) => a.ref.length > 0);
  return clean.length > 0 ? JSON.stringify(clean) : null;
}
