import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import {
  getOutingLogs,
  getOutingLogsForBranch,
  addOutingLog,
  updateOutingLog,
  deleteOutingLog,
  getOutingLog,
} from "@/lib/sheets";
import { AUTH_COOKIE_NAME, isValidAuthToken } from "@/lib/auth";

// GET /api/outings?class=プロンポン　年長&month=2026-08
// GET /api/outings?branch=プロンポン&month=2026-08 (merged across the branch's classes)
export async function GET(req: NextRequest) {
  const className = req.nextUrl.searchParams.get("class");
  const branch = req.nextUrl.searchParams.get("branch");
  const month = req.nextUrl.searchParams.get("month");

  if ((!className && !branch) || !month || !/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json(
      { error: "Missing or invalid 'class'/'branch'/'month' query params" },
      { status: 400 }
    );
  }

  try {
    const entries = branch
      ? await getOutingLogsForBranch(branch, month)
      : await getOutingLogs(className!, month);
    return NextResponse.json({ entries });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to fetch outings" }, { status: 500 });
  }
}

type Payload = {
  date?: unknown;
  className?: unknown;
  headcount?: unknown;
  departureTime?: unknown;
  departureSign?: unknown;
  returnTime?: unknown;
  returnSign?: unknown;
  description?: unknown;
};

function validatePayload(body: Payload) {
  const {
    date,
    className,
    headcount,
    departureTime,
    departureSign,
    returnTime,
    returnSign,
    description,
  } = body;
  if (
    typeof date !== "string" ||
    typeof className !== "string" ||
    typeof headcount !== "number" ||
    !Number.isFinite(headcount) ||
    headcount < 0 ||
    typeof departureTime !== "string" ||
    typeof departureSign !== "string" ||
    typeof returnTime !== "string" ||
    typeof returnSign !== "string" ||
    typeof description !== "string"
  ) {
    return null;
  }
  // returnTime and returnSign are a pair — either both filled (confirmed
  // back) or both blank (not back yet), never just one.
  if ((returnTime === "") !== (returnSign === "")) {
    return null;
  }
  return {
    date,
    className,
    headcount: Math.floor(headcount),
    departureTime,
    departureSign,
    returnTime,
    returnSign,
    description,
  };
}

// POST /api/outings  { date, className, headcount, departureTime, departureSign, returnTime, returnSign, description }
export async function POST(req: NextRequest) {
  const body = (await req.json()) ?? {};
  const fields = validatePayload(body);
  if (!fields) {
    return NextResponse.json({ error: "Missing or invalid fields" }, { status: 400 });
  }

  try {
    const id = randomUUID();
    await addOutingLog({ id, ...fields });
    return NextResponse.json({ id });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to add outing" }, { status: 500 });
  }
}

// PATCH /api/outings  { id, date, className, headcount, departureTime, returnTime, description }
export async function PATCH(req: NextRequest) {
  const body = (await req.json()) ?? {};
  const { id } = body;
  const fields = validatePayload(body);
  if (typeof id !== "string" || !id || !fields) {
    return NextResponse.json({ error: "Missing id or invalid fields" }, { status: 400 });
  }

  try {
    // The staff code (/staff) may only RECORD THE RETURN of an entry that is
    // not back yet -- never edit a saved record. Everything except the
    // return time/sign is taken from the saved row, whatever was sent.
    // (proxy.ts already let this request through, so a request without the
    // main login here is a staff one.)
    const isMainLogin = await isValidAuthToken(req.cookies.get(AUTH_COOKIE_NAME)?.value);
    if (!isMainLogin) {
      const existing = await getOutingLog(id);
      if (!existing || existing.returnTime !== "" || fields.returnTime === "") {
        return NextResponse.json({ error: "Staff may only record a return" }, { status: 403 });
      }
      const { id: _ignored, ...saved } = existing;
      await updateOutingLog(id, {
        ...saved,
        returnTime: fields.returnTime,
        returnSign: fields.returnSign,
      });
      return NextResponse.json({ ok: true });
    }

    await updateOutingLog(id, fields);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to update outing" }, { status: 500 });
  }
}

// DELETE /api/outings?id=...
export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing 'id' query param" }, { status: 400 });
  }

  try {
    await deleteOutingLog(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to delete outing" }, { status: 500 });
  }
}
