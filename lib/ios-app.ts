// KID-2641 (P3 iOS): Apple App Site Association (AASA) for the Sunshine
// Capacitor iOS app's Universal Links.
//
// Served as code from app/api/apple-app-site-association (rewritten from
// /.well-known/apple-app-site-association in next.config.mjs), mirroring
// /.well-known/assetlinks.json: the response is resolved per REQUEST HOST
// through the same per-origin tenancy rule as every tenant surface, so only
// the Sunshine host publishes the association for the Sunshine iOS app.
//
// The appID is <Apple Team ID>.<bundle id>. The Team ID comes from the
// deployment env (APPLE_TEAM_ID, ten alphanumeric characters from the Apple
// Developer account membership page) and is NOT committed. A deploy without
// it fails closed (404) instead of publishing a wrong or partial appID.
import { splitSubdomainHost } from "./subdomain";

/** Matches appId in capacitor.config.ts / ios/App/App.xcodeproj. */
export const IOS_BUNDLE_ID = "sunshine.kiddy.app";

/** Same host registry rule as lib/twa.ts: only the Sunshine subdomain
 *  publishes the native-app association files. */
const IOS_PACKAGES_BY_SUBDOMAIN: Record<string, string> = {
  sunshine: IOS_BUNDLE_ID,
};

export type AppleAppSiteAssociation = {
  applinks: {
    details: Array<{
      appIDs: string[];
      components: Array<{ "/": string; comment?: string }>;
    }>;
  };
};

/** APPLE_TEAM_ID in the shape Apple uses for Team IDs (10 alphanumerics). */
export function appleTeamIdFromEnv(
  env: Record<string, string | undefined> = process.env
): string | null {
  const teamId = (env.APPLE_TEAM_ID ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{10}$/.test(teamId) ? teamId : null;
}

/** The AASA payload the REQUEST host must publish, or null when the host
 *  carries no iOS app or the Team ID is missing/malformed (fail closed). */
export function appleAppSiteAssociationForHost(
  host: string | null | undefined,
  teamId: string | null | undefined
): AppleAppSiteAssociation | null {
  const ctx = splitSubdomainHost(host);
  if (ctx.kind !== "subdomain") return null;
  const bundleId = IOS_PACKAGES_BY_SUBDOMAIN[ctx.slug];
  if (!bundleId) return null;
  const team = (teamId ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(team)) return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${team}.${bundleId}`],
          components: [
            {
              "/": "/*",
              comment: "Open sunshine.kiddyapp.net links in the Sunshine Daycare app",
            },
          ],
        },
      ],
    },
  };
}
