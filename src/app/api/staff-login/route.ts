import { NextRequest, NextResponse } from "next/server";
import { STAFF_COOKIE_NAME, checkStaffCode, createStaffToken } from "@/lib/auth";
import { isBlocked, recordFailure, recordSuccess } from "@/lib/rateLimit";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Same shape as /api/login, but for the staff code. Rate-limit buckets are
// prefixed so a staff device's typos never lock anyone out of the main login.
export async function POST(req: NextRequest) {
  const key = `staff:${req.headers.get("x-forwarded-for") ?? "unknown"}`;

  if (isBlocked(key)) {
    return NextResponse.json(
      { error: "試行回数が多すぎます。しばらくしてから再度お試しください" },
      { status: 429 }
    );
  }

  const body = await req.json().catch(() => null);
  const code = body?.code;

  await sleep(500 + Math.random() * 500);

  if (typeof code !== "string" || !(await checkStaffCode(code))) {
    recordFailure(key);
    return NextResponse.json({ error: "コードが違います" }, { status: 401 });
  }

  recordSuccess(key);

  const token = await createStaffToken();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(STAFF_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 90, // 90 days — staff phones stay signed in
  });
  return res;
}
