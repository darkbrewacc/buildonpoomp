import { NextResponse, type NextRequest } from "next/server";
import { isMint } from "@/lib/format";

export function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") || "").trim().slice(0, 60);
  const to = isMint(q) ? `/t/${q}` : q ? `/?q=${encodeURIComponent(q)}` : "/";
  return NextResponse.redirect(new URL(to, req.url), 303);
}
