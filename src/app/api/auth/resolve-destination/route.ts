import { NextResponse } from "next/server";
import {
  resolveDestinationForIdentity,
  resolveServerIdentity,
} from "@/lib/platform/identity";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requested = url.searchParams.get("next");

  const identity = await resolveServerIdentity();
  const destination = resolveDestinationForIdentity(identity, requested);

  return NextResponse.json({
    kind: identity.kind,
    destination,
  });
}
