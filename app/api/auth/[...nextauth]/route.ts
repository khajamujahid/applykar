import type { NextRequest } from "next/server";
import { handlers } from "@/auth";
import { rateLimit } from "@/lib/rate-limit";

// Rate limit only the actions that do work (sign-in, callback); session/csrf reads stay unlimited.
async function limited(request: NextRequest) {
  return /\/api\/auth\/(signin|callback)/.test(request.nextUrl.pathname) ? rateLimit(request, "auth") : null;
}

export async function GET(request: NextRequest) {
  return (await limited(request)) ?? handlers.GET(request);
}

export async function POST(request: NextRequest) {
  return (await limited(request)) ?? handlers.POST(request);
}
