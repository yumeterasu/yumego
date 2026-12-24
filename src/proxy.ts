import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE_NAME,
  STAFF_COOKIE_NAME,
  isValidAuthToken,
  isValidStaffToken,
} from "@/lib/auth";

const PUBLIC_PATHS = [
  "/login",
  "/api/login",
  "/staff/login",
  "/api/staff-login",
  "/manifest.json",
  "/sw.js",
  "/robots.txt",
  // Called by a scheduled GitHub Actions workflow with no browser
  // session/cookie -- protected instead by its own bearer-secret check
  // (see src/app/api/cron/report-sync/route.ts), not the cookie gate.
  "/api/cron/report-sync",
];

// What the staff cookie (Thai staff, 入退出記録 only) may reach. Everything
// else -- the rest of the pages and every other API -- needs the main
// login. Deleting a log entry and editing the destination list are left
// out on purpose. PATCH is only for recording a return: /api/outings itself
// refuses any other change from a staff request.
const STAFF_PAGE = "/staff";
const STAFF_API: Record<string, string[]> = {
  "/api/outings": ["GET", "POST", "PATCH"],
  "/api/outings/destinations": ["GET"],
  "/api/class-teacher": ["GET"],
  "/api/extra-classes": ["GET"],
  "/api/version": ["GET"],
};

function staffMayAccess(method: string, pathname: string): boolean {
  if (pathname === STAFF_PAGE) return method === "GET" || method === "HEAD";
  return STAFF_API[pathname]?.includes(method) ?? false;
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  if (PUBLIC_PATHS.some((p) => pathname === p)) {
    return NextResponse.next();
  }

  const token = req.cookies.get(AUTH_COOKIE_NAME)?.value;
  const authenticated = await isValidAuthToken(token);

  if (authenticated) {
    return NextResponse.next();
  }

  const staffToken = req.cookies.get(STAFF_COOKIE_NAME)?.value;
  if (await isValidStaffToken(staffToken)) {
    if (staffMayAccess(req.method, pathname)) {
      return NextResponse.next();
    }
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    // Any other page: send the staff member back to their one page.
    return NextResponse.redirect(new URL(STAFF_PAGE, req.url));
  }

  if (pathname === STAFF_PAGE) {
    const staffLoginUrl = new URL("/staff/login", req.url);
    staffLoginUrl.searchParams.set("next", pathname + search);
    return NextResponse.redirect(staffLoginUrl);
  }

  const loginUrl = new URL("/login", req.url);
  loginUrl.searchParams.set("next", pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    /*
     * Match all paths except:
     * - _next/static, _next/image (Next.js internals)
     * - favicon.ico, and common static assets
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
