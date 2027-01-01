// KID-2453: presigned direct uploads for sensitive media.
//
// The browser compresses the file (KID-2450), asks this module for a
// short-lived R2 PUT URL, uploads straight to R2, and then submits the server
// action with the resulting private REF. The action calls takeUploadedRef()
// before touching the database: it verifies the REF belongs to the caller's
// tenant/purpose folder, HEADs the object in R2, and re-applies the same size
// and MIME ceiling the multipart path enforced. A forged or oversized object
// is deleted and refused, so the presigned URL never becomes a cap bypass.
//
// Fallback: if direct upload is unavailable (R2 unconfigured, network error)
// the client submits the File as before and the action uploads it server-side
// through lib/storage.ts. Both paths end at the same REF model.

import {
  MAX_EVENT_ATTACHMENT_BYTES,
  MAX_OBSERVATION_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_NEWSFEED_ATTACHMENT_BYTES,
  MAX_PHOTO_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
  MAX_DRIVE_FILE_BYTES,
  DOCUMENT_MIME_EXT,
  PHOTO_MIME_EXT,
  VIDEO_MIME_EXT,
  mediaKind,
} from "./media-limits";
import { MAX_PAYMENT_PROOF_BYTES, PAYMENT_PROOF_TYPES } from "./payment-proof";
import { CONTRACT_TYPES, MAX_CONTRACT_BYTES } from "./contract";
import {
  deletePrivateObject,
  headPrivateObject,
  isR2PrivateRef,
  privateRefPath,
  r2PrivateRef,
  signedPrivateUpload,
} from "./storage";

export type UploadPurpose =
  | "photo"
  | "proof"
  | "contract"
  | "drive"
  | "newsfeed"
  | "message"
  | "event"
  | "observation";

export type UploadIntent = {
  purpose: UploadPurpose;
  entityType?: string;
  entityId?: string;
  fileName?: string;
  contentType: string;
  size: number;
};

type PurposeConfig = {
  folder: string;
  maxBytes: number;
  /** KID-2509: video-only ceiling for purposes that carry larger videos on
   *  the direct-to-R2 path. Photos on the same purpose keep `maxBytes`. */
  videoMaxBytes?: number;
  /** null means any non-empty content type is acceptable. */
  mimes: Record<string, string> | null;
};

const PURPOSE_CONFIG: Record<UploadPurpose, PurposeConfig> = {
  photo: { folder: "photos", maxBytes: MAX_PHOTO_UPLOAD_BYTES, mimes: PHOTO_MIME_EXT },
  proof: { folder: "payments", maxBytes: MAX_PAYMENT_PROOF_BYTES, mimes: PAYMENT_PROOF_TYPES },
  contract: { folder: "contracts", maxBytes: MAX_CONTRACT_BYTES, mimes: CONTRACT_TYPES },
  drive: {
    folder: "drive",
    // KID-2467: the drive is documents-only. Photos, videos and images are
    // refused here and re-checked against the stored object's HEAD MIME.
    maxBytes: MAX_DRIVE_FILE_BYTES,
    mimes: DOCUMENT_MIME_EXT,
  },
  newsfeed: {
    folder: "newsfeed",
    maxBytes: MAX_NEWSFEED_ATTACHMENT_BYTES,
    videoMaxBytes: MAX_VIDEO_UPLOAD_BYTES,
    mimes: { ...PHOTO_MIME_EXT, ...VIDEO_MIME_EXT, "application/pdf": "pdf" },
  },
  message: {
    folder: "messages",
    maxBytes: MAX_MESSAGE_ATTACHMENT_BYTES,
    mimes: { ...PHOTO_MIME_EXT, ...VIDEO_MIME_EXT, "application/pdf": "pdf" },
  },
  // KID-2466: event attachments are photos and videos only (no documents).
  event: {
    folder: "events",
    maxBytes: MAX_EVENT_ATTACHMENT_BYTES,
    videoMaxBytes: MAX_VIDEO_UPLOAD_BYTES,
    mimes: { ...PHOTO_MIME_EXT, ...VIDEO_MIME_EXT },
  },
  // KID-2618: observation attachments accept photos, videos and the same
  // documents the modal's picker offers, all stored privately under
  // observations/<instituteId>/<uuid>.<ext>.
  observation: {
    folder: "observations",
    maxBytes: MAX_OBSERVATION_ATTACHMENT_BYTES,
    videoMaxBytes: MAX_VIDEO_UPLOAD_BYTES,
    mimes: { ...PHOTO_MIME_EXT, ...VIDEO_MIME_EXT, ...DOCUMENT_MIME_EXT },
  },
};

export function uploadPurposeConfig(purpose: UploadPurpose): PurposeConfig {
  return PURPOSE_CONFIG[purpose];
}

/** The byte ceiling that applies to one content type within a purpose.
 *  KID-2509: newsfeed/event videos get `videoMaxBytes`; everything else keeps
 *  the purpose's original `maxBytes`. */
export function maxUploadBytesFor(
  purpose: UploadPurpose,
  contentType: string | undefined | null
): number {
  const config = PURPOSE_CONFIG[purpose];
  if (!config) return 0;
  if (config.videoMaxBytes && mediaKind(contentType) === "video") {
    return config.videoMaxBytes;
  }
  return config.maxBytes;
}

export function isUploadPurpose(value: unknown): value is UploadPurpose {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PURPOSE_CONFIG, value);
}

export function validateUploadIntent(intent: UploadIntent): { ok: true; ext: string } | { ok: false; code: "type" | "size" | "purpose" } {
  if (!isUploadPurpose(intent.purpose)) return { ok: false, code: "purpose" };
  const config = PURPOSE_CONFIG[intent.purpose];
  const size = Number(intent.size ?? 0);
  const type = String(intent.contentType ?? "").toLowerCase();
  if (!(size > 0)) return { ok: false, code: "type" };
  if (size > maxUploadBytesFor(intent.purpose, type)) return { ok: false, code: "size" };
  if (config.mimes) {
    const ext = config.mimes[type];
    if (!ext) return { ok: false, code: "type" };
    return { ok: true, ext };
  }
  // Any-type purposes (none today) still need a non-empty MIME.
  if (!type) return { ok: false, code: "type" };
  return { ok: true, ext: extFor(type) };
}

function extFor(type: string): string {
  const known = { ...PHOTO_MIME_EXT, ...VIDEO_MIME_EXT }[type];
  if (known) return known;
  if (type === "application/pdf") return "pdf";
  const tail = type.split("/")[1]?.replace(/[^a-z0-9]+/gi, "").slice(0, 8);
  return tail || "bin";
}

/** Deterministic, tenant-scoped object key for a direct upload. */
export function uploadKeyFor(
  intent: UploadIntent,
  instituteId: string,
  ext: string,
  uuid: string
): string | null {
  const config = PURPOSE_CONFIG[intent.purpose];
  if (!config) return null;
  const now = Date.now();
  switch (intent.purpose) {
    case "photo": {
      // KID-2481: room photos ride the same photo purpose and private-REF
      // model as child/staff avatars.
      // KID-2535/F-04: do not fold an unknown type into "child" — the presign
      // route authorizes the exact type, and the key must encode it.
      const entityType = String(intent.entityType ?? "");
      if (entityType !== "child" && entityType !== "staff" && entityType !== "room") return null;
      const entityId = String(intent.entityId ?? "");
      if (!entityId) return null;
      return `${config.folder}/${instituteId}/${entityType}/${entityId}/photo-${now}-${uuid}.${ext}`;
    }
    case "proof": {
      const billingId = String(intent.entityId ?? "");
      if (!billingId) return null;
      return `${config.folder}/${instituteId}/${billingId}/proof-${now}-${uuid}.${ext}`;
    }
    case "contract":
      return `${config.folder}/${instituteId}/signed-${now}-${uuid}.${ext}`;
    default:
      return `${config.folder}/${instituteId}/${uuid}.${ext}`;
  }
}

export type PresignResult =
  | {
      ok: true;
      key: string;
      ref: string;
      url: string;
      headers: Record<string, string>;
      expiresIn: number;
      maxBytes: number;
    }
  | { ok: false; code: string; maxBytes: number };

/** Mint the direct-upload ticket. Authorization (who may upload for this
 *  tenant/entity) is the caller's responsibility; the action re-checks before
 *  the REF becomes a row value. */
export async function presignMediaUpload(
  intent: UploadIntent,
  instituteId: string
): Promise<PresignResult> {
  const maxBytes = maxUploadBytesFor(intent.purpose, intent.contentType);
  const validation = validateUploadIntent(intent);
  if (!validation.ok) {
    return { ok: false, code: validation.code, maxBytes };
  }
  const key = uploadKeyFor(intent, instituteId, validation.ext, crypto.randomUUID());
  if (!key) return { ok: false, code: "purpose", maxBytes };
  const ticket = await signedPrivateUpload(key, intent.contentType);
  if (!ticket) return { ok: false, code: "unavailable", maxBytes };
  return {
    ok: true,
    key,
    ref: r2PrivateRef(key),
    url: ticket.url,
    headers: ticket.headers,
    expiresIn: ticket.expiresIn,
    maxBytes,
  };
}

export type UploadedRefResult =
  | { ok: true; ref: string; key: string; size: number; contentType: string }
  | { ok: false; code: "missing" | "invalid" | "size" | "type" | "purpose" };

/** Finalize a direct upload: verify ownership, existence, size and MIME.
 *  Invalid objects are removed rather than left as orphaned tenant data. */
export async function takeUploadedRef(
  formData: FormData,
  opts: { purpose: UploadPurpose; instituteId: string; field?: string }
): Promise<UploadedRefResult> {
  const raw = String(formData.get(opts.field ?? "fileRef") ?? "").trim();
  if (!raw) return { ok: false, code: "missing" };
  if (!isR2PrivateRef(raw)) return { ok: false, code: "invalid" };
  const key = privateRefPath(raw);
  const config = uploadPurposeConfig(opts.purpose);
  if (!key.startsWith(`${config.folder}/${opts.instituteId}/`)) {
    return { ok: false, code: "invalid" };
  }
  const head = await headPrivateObject(key);
  if (!head) return { ok: false, code: "invalid" };
  const contentType = String(head.contentType ?? "").split(";")[0]!.trim().toLowerCase();
  // KID-2509: the ceiling follows the stored object's real content type, so a
  // video may use 30 MB while a photo on the same purpose keeps its old cap.
  // Size is checked before MIME so an oversize object is always reported and
  // removed, even when its HEAD lacks a usable type.
  const maxBytes = maxUploadBytesFor(opts.purpose, contentType);
  if (head.size <= 0 || head.size > maxBytes) {
    await deletePrivateObject(key);
    return { ok: false, code: "size" };
  }
  if (config.mimes && !config.mimes[contentType]) {
    await deletePrivateObject(key);
    return { ok: false, code: "type" };
  }
  return {
    ok: true,
    ref: raw,
    key,
    size: head.size,
    contentType,
  };
}

/** Content type sanity for the client fallback path. */
export function isAllowedPurposeMime(purpose: UploadPurpose, contentType: string): boolean {
  const config = uploadPurposeConfig(purpose);
  if (!config.mimes) return !!contentType;
  return !!config.mimes[String(contentType ?? "").toLowerCase()];
}

export function mediaKindForPurpose(purpose: UploadPurpose, contentType: string) {
  void purpose;
  return mediaKind(contentType);
}
