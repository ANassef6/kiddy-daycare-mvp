// KID-2535/F-08: the one finalize gate every direct-upload REF passes through.
//
// takeUploadedRef() already verifies the REF format, the tenant folder, the
// object's HEAD size and its MIME. What it could not see is the ENTITY in the
// key: an action could receive a REF minted for another child/staff/room/
// payment and write it wherever the caller's form pointed. This wrapper adds
// that binding:
//
//   1. the key's entity segment must match the entity the action is writing;
//   2. the actor must still be authorized for that entity (a presign ticket is
//      not a durable grant).
//
// Purposes with tenant-only keys delegate straight to takeUploadedRef. Legacy
// REFs keep working because the key shapes are unchanged; only a mismatch is
// newly refused.

import {
  takeUploadedRef,
  uploadPurposeConfig,
  type UploadPurpose,
} from "./media-upload";
import {
  authorizeUploadEntity,
  normalizeUploadEntityType,
  uploadEntityRequirement,
  type UploadActor,
} from "./media-authz";
import { privateRefPath } from "./storage";

export type FinalizeUploadOptions = {
  purpose: UploadPurpose;
  instituteId: string;
  field?: string;
  actor: UploadActor;
  /** The entity the action is about to write. Required for entity purposes. */
  entityType?: string;
  entityId?: string;
};

export type FinalizeUploadResult =
  | { ok: true; ref: string; key: string; size: number; contentType: string }
  | {
      ok: false;
      code: "missing" | "invalid" | "size" | "type" | "purpose" | "forbidden";
    };

/** Read the entity segment(s) a storage key encodes. Returns null when the
 *  key is not shaped like the purpose's key. */
export function parseUploadKeyEntity(
  purpose: UploadPurpose,
  key: string
): { entityType: string | null; entityId: string | null } | null {
  const folder = uploadPurposeConfig(purpose).folder;
  const parts = String(key ?? "").split("/");
  if (parts[0] !== folder) return null;
  if (purpose === "photo") {
    if (parts.length < 5) return null;
    return { entityType: parts[2] ?? null, entityId: parts[3] ?? null };
  }
  if (purpose === "proof") {
    if (parts.length < 4) return null;
    return { entityType: null, entityId: parts[2] ?? null };
  }
  return { entityType: null, entityId: null };
}

export async function finalizeUploadedRef(
  formData: FormData,
  opts: FinalizeUploadOptions
): Promise<FinalizeUploadResult> {
  const verified = await takeUploadedRef(formData, {
    purpose: opts.purpose,
    instituteId: opts.instituteId,
    field: opts.field,
  });
  if (!verified.ok) return verified;

  const req = uploadEntityRequirement(opts.purpose);
  if (!req.entityTypes.length) return verified;

  const expectedType = normalizeUploadEntityType(opts.purpose, opts.entityType);
  const expectedId = String(opts.entityId ?? "").trim();
  if (!expectedType || !expectedId) return { ok: false, code: "invalid" };

  if (req.entityScoped) {
    const encoded = parseUploadKeyEntity(opts.purpose, verified.key);
    if (!encoded) return { ok: false, code: "invalid" };
    if (!encoded.entityId || encoded.entityId !== expectedId) {
      // Do NOT delete: the object may legitimately belong to the entity the
      // key names. Refusing the write is enough to stop the reuse.
      return { ok: false, code: "invalid" };
    }
    if (encoded.entityType && encoded.entityType !== expectedType) {
      return { ok: false, code: "invalid" };
    }
  }

  const authz = await authorizeUploadEntity({
    purpose: opts.purpose,
    instituteId: opts.instituteId,
    entityType: expectedType,
    entityId: expectedId,
    actor: opts.actor,
  });
  if (!authz.ok) {
    return { ok: false, code: authz.code === "purpose" ? "purpose" : "forbidden" };
  }
  return verified;
}

/** Test/diagnostic helper: the raw key behind a private REF. */
export function uploadRefKey(ref: string): string {
  return privateRefPath(ref);
}
