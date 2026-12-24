import { NextResponse } from "next/server";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const ALLOWED_KINDS = new Set(["logo", "signature", "stamp"]);
const ALLOWED_MIME = new Map<string, string>([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
]);
const MAX_BYTES = 2 * 1024 * 1024; // 2 MB

export async function POST(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission(
      "billing.manage_settings",
    );
    const formData = await request.formData().catch(() => null);
    if (!formData) {
      return NextResponse.json(
        { error: "Expected multipart form data" },
        { status: 400 },
      );
    }

    const kind = String(formData.get("kind") || "").trim();
    const file = formData.get("file");
    if (!ALLOWED_KINDS.has(kind)) {
      return NextResponse.json(
        { error: "Invalid asset kind. Use logo, signature, or stamp." },
        { status: 400 },
      );
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing image file" }, { status: 400 });
    }
    const ext = ALLOWED_MIME.get(file.type);
    if (!ext) {
      return NextResponse.json(
        { error: "Only PNG, JPEG, and WebP images are supported." },
        { status: 400 },
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json(
        { error: "Image must be 2 MB or smaller." },
        { status: 400 },
      );
    }

    const objectPath = `${ctx.accountId}/${kind}-${Date.now()}.${ext}`;
    const bytes = new Uint8Array(await file.arrayBuffer());

    const { error: upErr } = await adminDb.storage
      .from("billing-assets")
      .upload(objectPath, bytes, {
        contentType: file.type,
        upsert: true,
      });

    if (upErr) {
      return NextResponse.json(
        { error: upErr.message || "Failed to upload asset" },
        { status: 500 },
      );
    }

    const { data: signed, error: signErr } = await adminDb.storage
      .from("billing-assets")
      .createSignedUrl(objectPath, 60 * 60 * 24 * 365 * 5);

    if (signErr || !signed?.signedUrl) {
      return NextResponse.json(
        { error: signErr?.message || "Failed to sign uploaded asset URL" },
        { status: 500 },
      );
    }

    return NextResponse.json({ url: signed.signedUrl, path: objectPath });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
