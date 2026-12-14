import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Routes that require an authenticated session. Enforcement is opt-in via
// ENFORCE_AUTH_ROUTES=true so the app keeps working (wallet + contracts) even
// when the backend Privy verification endpoint is not configured.
const PROTECTED = ["/dashboard", "/deals/new", "/deals"];

export function middleware(request: NextRequest) {
  if (process.env.ENFORCE_AUTH_ROUTES !== "true") {
    return NextResponse.next();
  }
  const pathname = request.nextUrl.pathname;
  if (!PROTECTED.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return NextResponse.next();
  }
  const hasSession = request.cookies.has("te_session");
  if (!hasSession) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*", "/deals/new", "/deals/:path*"],
};
