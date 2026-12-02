import { NextRequest, NextResponse } from "next/server";
import { getAccount, readSessionFromCookie } from "@/lib/auth";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { RATE_LIMIT_RULES, throttle } from "@/lib/rate-limit";
import {
  isUploadPurpose,
  maxUploadBytesFor,
  presignMediaUpload,
  validateUploadIntent,
  type UploadIntent,
} from "@/lib/media-upload";
import {
  authorizeUploadEntity,
  uploadEntityRequirement,
} from "@/lib/media-authz";
import { storageProvider } from "@/lib/storage";

export const dynamic = "force-dynamic";

const ERROR_STATUS: Record<string, number> = {
  unauthorized: 401,
  forbidden: 403,
  invalid: 400,
  bad_request: 400,
  type: 422,
  size: 422,
  purpose: 422,
  unavailable: 503,
};

function error(code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status: ERROR_STATUS[code] ?? 400 });
}

/** KID-2453: issue a short-lived R2 PUT ticket for one prepared media file.
 *  KID-2535/F-04: an entity-scoped purpose (child/staff/room photo, payment
 *  proof, daycare contract) must name an entity this account may write, and
 *  that authorization happens BEFORE a ticket exists. The finalizing action
 *  re-checks the entity encoded in the key (lib/media-finalize.ts), so this
 *  endpoint cannot become a storage cap or cross-entity bypass. */
export async function POST(req: NextRequest) {
  const cookie = req.headers.get("cookie");
  const session = readSessionFromCookie(cookie);
  if (!session) return error("unauthorized", "Sign in to upload media.");
  const account = await getAccount(session.accountId);
  if (!account) return error("unauthorized", "Account not found.");

  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, session.accountId)).ok) {
    return NextResponse.json(
      { error: { code: "rate_limited", message: "Too many uploads. Try again shortly." } },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // KID-2535: use the request tenant (not the session's primary daycare), so a
  // cross-tenant host/session pairing cannot mint a ticket for another centre.
  const instituteId = await resolveTenantInstituteId();
  if (!instituteId) return error("forbidden", "No daycare is selected for this upload.");
  if (!storageProvider()) return error("unavailable", "Media storage is not configured.");
  if (storageProvider() !== "r2") {
    return error("unavailable", "Direct uploads need R2; the form will use the server path.");
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return error("bad_request", "Expected a JSON body.");
  }

  const purpose = body.purpose;
  if (!isUploadPurpose(purpose)) return error("purpose", "Unknown upload purpose.");

  const rawEntityType = typeof body.entityType === "string" ? body.entityType : undefined;
  const rawEntityId = typeof body.entityId === "string" ? body.entityId : undefined;
  let entityType: string | undefined;
  let entityId: string | undefined;
  const requirement = uploadEntityRequirement(purpose);
  if (requirement.entityTypes.length > 0) {
    if (!rawEntityType || !rawEntityId) {
      return error("invalid", "This upload needs its target entity.");
    }
    const authz = await authorizeUploadEntity({
      purpose,
      instituteId,
      entityType: rawEntityType,
      entityId: rawEntityId,
      actor: { accountId: session.accountId, role: String(account.role ?? "") },
    });
    if (!authz.ok) {
      return error(
        authz.code === "purpose" ? "purpose" : authz.code === "forbidden" ? "forbidden" : "invalid",
        authz.code === "forbidden"
          ? "You do not have access to this upload target."
          : "Unknown upload target."
      );
    }
    entityType = authz.entityType;
    entityId = authz.entityId;
  } else if (rawEntityType || rawEntityId) {
    // A tenant-only purpose has no entity segment in its key. Accepting one
    // would imply a binding the finalize step cannot enforce.
    return error("invalid", "This upload purpose does not take an entity.");
  }

  const intent: UploadIntent = {
    purpose,
    entityType,
    entityId,
    fileName: typeof body.fileName === "string" ? body.fileName : undefined,
    contentType: String(body.contentType ?? ""),
    size: Number(body.size ?? 0),
  };
  const validation = validateUploadIntent(intent);
  if (!validation.ok) {
    return error(
      validation.code,
      validation.code === "size"
        ? `File is larger than ${maxUploadBytesFor(purpose, intent.contentType)} bytes.`
        : "Unsupported file type."
    );
  }

  const ticket = await presignMediaUpload(intent, instituteId);
  if (!ticket.ok) {
    const code = ticket.code === "size" || ticket.code === "type" ? ticket.code : "unavailable";
    return error(code, code === "size" ? "File is too large." : "Direct upload is unavailable.");
  }

  return NextResponse.json({
    uploadUrl: ticket.url,
    key: ticket.key,
    ref: ticket.ref,
    headers: ticket.headers,
    expiresIn: ticket.expiresIn,
    maxBytes: ticket.maxBytes,
  });
}
