// KID-2535/F-04 + F-08: entity authorization for media uploads.
//
// A presigned upload key carries the tenant AND (for entity-scoped purposes)
// the entity type/id. Before F-04 the presign route issued such a key from
// whatever entityType/entityId the browser sent, and the finalize step only
// checked the tenant prefix — so a caller could ask for a child/staff/room/
// payment folder they had no right to. This module is the single authority
// both ends share:
//
//   * the presign route calls authorizeUploadEntity BEFORE minting a ticket;
//   * the centralized finalize helper calls it again and also compares the
//     key's entity segment with the entity the action is about to write.
//
// Roles follow the actions that own each upload surface: child photos are a
// child edit in the staff scope or a full parent on their own child while the
// child-data toggle is ON (KID-2650), staff photos are self-or-admin, room
// photos are admin-only, payment proofs need the parent's own family link,
// and the daycare subscription proof needs the owner. Purposes whose keys are
// tenant-only (drive/newsfeed/message/event) carry no entity and are
// authorized by the signed-in tenant session alone.

import { queryGet } from "./db";
import { isChildInScope, familyRoleForChild, parentChildDataAllowed } from "./store";
import { isAdminRole, isOwnerRole } from "./role";
import type { UploadPurpose } from "./media-upload";

export type UploadActor = { accountId: string; role: string };

export type EntityRequirement = {
  /** Accepted entity type values for the purpose, in normalized form. */
  entityTypes: readonly string[];
  /** true when the purpose's key embeds the entity id. */
  entityScoped: boolean;
};

const NO_ENTITY: EntityRequirement = { entityTypes: [], entityScoped: false };

const PURPOSE_REQUIREMENTS: Record<UploadPurpose, EntityRequirement> = {
  photo: { entityTypes: ["child", "staff", "room"], entityScoped: true },
  // The proof key is `payments/<institute>/<entityId>/proof-…`: the id is the
  // child_billing row (parent proof) or the daycare_invoice row (owner proof).
  proof: { entityTypes: ["billing", "invoice"], entityScoped: true },
  contract: { entityTypes: ["institute"], entityScoped: false },
  drive: NO_ENTITY,
  newsfeed: NO_ENTITY,
  message: NO_ENTITY,
  event: NO_ENTITY,
  observation: NO_ENTITY,
};

export function uploadEntityRequirement(purpose: UploadPurpose): EntityRequirement {
  return PURPOSE_REQUIREMENTS[purpose] ?? NO_ENTITY;
}

/** Photo keys only know three entity types; `uploadKeyFor` folds everything
 *  non-staff/non-room into "child". Presign must not rely on that fallback, so
 *  the normalized value is validated here first. */
export function normalizeUploadEntityType(purpose: UploadPurpose, raw: unknown): string | null {
  const value = String(raw ?? "").trim().toLowerCase();
  const req = uploadEntityRequirement(purpose);
  if (!req.entityTypes.includes(value)) return null;
  return value;
}

function canEditChildMedia(role: string): boolean {
  return isAdminRole(role) || role === "staff" || role === "carer";
}

export type EntityAuthzResult =
  | { ok: true; entityType: string; entityId: string }
  | { ok: false; code: "forbidden" | "invalid" | "purpose" };

async function ownedRow(
  table: string,
  id: string,
  instituteId: string
): Promise<{ instituteId: string; row: Record<string, unknown> } | null> {
  const row = await queryGet(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, id);
  if (!row) return null;
  if (String(row.institute_id ?? "") !== instituteId) return null;
  return { instituteId, row };
}

/** Authorize one entity/purpose pair for this actor. Table names come from
 *  this module only; the id is always a bound parameter. */
export async function authorizeUploadEntity(args: {
  purpose: UploadPurpose;
  instituteId: string;
  entityType: unknown;
  entityId: unknown;
  actor: UploadActor;
}): Promise<EntityAuthzResult> {
  const { purpose, instituteId, actor } = args;
  const req = uploadEntityRequirement(purpose);
  if (!req.entityTypes.length) return { ok: false, code: "purpose" };
  if (!instituteId) return { ok: false, code: "forbidden" };

  const entityType = normalizeUploadEntityType(purpose, args.entityType);
  const entityId = String(args.entityId ?? "").trim();
  if (!entityType) return { ok: false, code: "invalid" };
  if (!entityId) return { ok: false, code: "invalid" };

  switch (purpose) {
    case "photo": {
      if (entityType === "child") {
        if (canEditChildMedia(actor.role)) {
          // KID-2481: staff-side child photo edits follow the classroom scope.
          if (!(await isChildInScope(instituteId, actor.accountId, entityId))) {
            return { ok: false, code: "forbidden" };
          }
          return { ok: true, entityType, entityId };
        }
        // KID-2650: the parent surface's "Edit child data" photo form rides
        // the presigned path too, so a full parent presigns and finalizes
        // their own child's photo. The gate mirrors the multipart fallback
        // (assertParentOwnsChild(childId, me, "childData")): the family link
        // must be `parent`, the child must belong to the request tenant, and
        // the center's child-data toggle must be ON. Family/pickup links and
        // every other non-staff role keep the refusal.
        const child = await queryGet("SELECT institute_id FROM child WHERE id = ? LIMIT 1", entityId);
        if (!child || String(child.institute_id ?? "") !== instituteId) {
          return { ok: false, code: "forbidden" };
        }
        if ((await familyRoleForChild(actor.accountId, entityId)) !== "parent") {
          return { ok: false, code: "forbidden" };
        }
        if (!(await parentChildDataAllowed(instituteId))) {
          return { ok: false, code: "forbidden" };
        }
        return { ok: true, entityType, entityId };
      }
      if (entityType === "staff") {
        if (!(await ownedRow("staff", entityId, instituteId))) return { ok: false, code: "forbidden" };
        if (isAdminRole(actor.role)) return { ok: true, entityType, entityId };
        const me = await queryGet("SELECT staff_id FROM account WHERE id = ? LIMIT 1", actor.accountId);
        if (!me?.staff_id || String(me.staff_id) !== entityId) {
          return { ok: false, code: "forbidden" };
        }
        return { ok: true, entityType, entityId };
      }
      // room
      if (!isAdminRole(actor.role)) return { ok: false, code: "forbidden" };
      if (!(await ownedRow("room", entityId, instituteId))) return { ok: false, code: "forbidden" };
      return { ok: true, entityType, entityId };
    }
    case "proof": {
      if (entityType === "billing") {
        const billing = await ownedRow("child_billing", entityId, instituteId);
        if (!billing) return { ok: false, code: "forbidden" };
        const childId = String(billing.row.child_id ?? "");
        const family = childId
          ? await queryGet(
              "SELECT 1 AS ok FROM family_member WHERE account_id = ? AND child_id = ? AND role != 'no_access' LIMIT 1",
              actor.accountId,
              childId
            )
          : undefined;
        if (!family) return { ok: false, code: "forbidden" };
        return { ok: true, entityType, entityId };
      }
      // invoice: the daycare's own subscription proof is the owner's surface.
      if (!isOwnerRole(actor.role)) return { ok: false, code: "forbidden" };
      const invoice = await ownedRow("daycare_invoice", entityId, instituteId);
      if (!invoice) return { ok: false, code: "forbidden" };
      const status = String(invoice.row.status ?? "");
      if (status !== "pending" && status !== "overdue") return { ok: false, code: "forbidden" };
      return { ok: true, entityType, entityId };
    }
    case "contract": {
      // No tenant UI presigns contracts today (the operator uploads them), but
      // the route accepts the purpose — bind it to this daycare and an admin.
      if (!isAdminRole(actor.role)) return { ok: false, code: "forbidden" };
      if (entityId !== instituteId) return { ok: false, code: "forbidden" };
      const institute = await queryGet("SELECT id FROM institute WHERE id = ? LIMIT 1", entityId);
      if (!institute) return { ok: false, code: "forbidden" };
      return { ok: true, entityType, entityId };
    }
    default:
      return { ok: false, code: "purpose" };
  }
}
