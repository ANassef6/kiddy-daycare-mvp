import { NextRequest, NextResponse } from "next/server";
import { requireMobileSession, brandingPayload, familiesPayload } from "@/lib/mobile-api";
import { getAccount } from "@/lib/auth";
import { familiesForAccount, parentPermissionsForInstitute } from "@/lib/store";

export const dynamic = "force-dynamic";

// Everything the mobile home screen needs in one call: account identity,
// white-label branding (theme tokens), and the parent's children with today's
// check-in/out status and daily report.
export async function GET(req: NextRequest) {
  const session = await requireMobileSession(req);
  if (session instanceof NextResponse) return session;

  const [branding, children, account, families] = await Promise.all([
    // KID-435: the brand is the session's own daycare, not the first institute.
    brandingPayload(session.accountId),
    familiesPayload(session.accountId),
    getAccount(session.accountId),
    familiesForAccount(session.accountId),
  ]);

  // KID-2570: the parent-app permissions for the signed-in family's center.
  // The app hides surfaces from these flags, but every write is re-checked
  // server-side (check-in/out reads the toggle directly; the mobile API has
  // no child-data or contact write today).
  const familyInstituteId = String(families[0]?.institute_id ?? "");
  const parentPermissions = familyInstituteId
    ? await parentPermissionsForInstitute(familyInstituteId)
    : { checkInOut: true, mediaTagging: true, childData: true, childContacts: true };

  return NextResponse.json({
    account: {
      id: account?.id,
      email: account?.email,
      role: account?.role,
      fullName: account?.full_name,
    },
    branding,
    children,
    parentPermissions,
  });
}