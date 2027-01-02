import { NextResponse } from "next/server";
import { appleAppSiteAssociationForHost, appleTeamIdFromEnv } from "@/lib/ios-app";

export const dynamic = "force-dynamic";

// KID-2641 (P3): /.well-known/apple-app-site-association is rewritten here
// (next.config.mjs). Apple fetches this file for Universal Links
// (com.apple.developer.associated-domains applinks:sunshine.kiddyapp.net);
// it must be served as application/json with no redirect. Same host rule as
// assetlinks: only the Sunshine host publishes the Sunshine app association.
export async function GET() {
  try {
    const host = (await (await import("next/headers")).headers()).get("host");
    const teamId = appleTeamIdFromEnv();
    if (!teamId) {
      return NextResponse.json(
        {
          error: {
            code: "ios_app_not_configured",
            message: "APPLE_TEAM_ID is not configured",
          },
        },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    const association = appleAppSiteAssociationForHost(host, teamId);
    if (!association) {
      return NextResponse.json(
        {
          error: {
            code: "no_ios_app",
            message: `No iOS app published for ${host}`,
          },
        },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(association, {
      headers: { "Cache-Control": "public, max-age=3600" },
    });
  } catch (err) {
    console.error("apple-app-site-association host resolution failed:", err);
    return NextResponse.json(
      {
        error: {
          code: "internal",
          message: "apple-app-site-association resolution failed",
        },
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
