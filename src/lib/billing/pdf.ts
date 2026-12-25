import "regenerator-runtime/runtime";
import fs from "node:fs";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  type RGB,
} from "pdf-lib";
import { amountInWords, maskBankAccountNumber, roundMoney } from "./calculations";
import type { BillingInvoice, BrandingSnapshot, PayrollSalarySlip } from "./types";

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 42;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

let cachedFonts: {
  regular: Buffer;
  bold: Buffer;
  devanagari: Buffer;
} | null = null;

function loadBundledFonts() {
  if (cachedFonts) return cachedFonts;
  const fontsDir = path.join(process.cwd(), "src", "lib", "billing", "fonts");
  const regularPath = path.join(fontsDir, "NotoSans-Regular.ttf");
  const boldPath = path.join(fontsDir, "NotoSans-Bold.ttf");
  const devanagariPath = path.join(fontsDir, "NotoSansDevanagari-Regular.ttf");

  if (
    fs.existsSync(regularPath) &&
    fs.existsSync(boldPath) &&
    fs.existsSync(devanagariPath)
  ) {
    cachedFonts = {
      regular: fs.readFileSync(regularPath),
      bold: fs.readFileSync(boldPath),
      devanagari: fs.readFileSync(devanagariPath),
    };
    return cachedFonts;
  }
  return null;
}

export type PdfImageBytesCache = Map<
  string,
  Promise<{ contentType: string; bytes: Uint8Array } | null>
>;

function hasDevanagariText(value: unknown): boolean {
  try {
    return /[\u0900-\u097F]/.test(JSON.stringify(value));
  } catch {
    return true;
  }
}

interface FontSet {
  regular: PDFFont;
  bold: PDFFont;
  devanagari: PDFFont;
  unicodeSupported: boolean;
}

async function embedFonts(
  doc: PDFDocument,
  needsDevanagari = true,
): Promise<FontSet> {
  const raw = loadBundledFonts();
  if (raw) {
    doc.registerFontkit(fontkit);
    if (needsDevanagari) {
      const [regular, bold, devanagari] = await Promise.all([
        doc.embedFont(raw.regular, { subset: true }),
        doc.embedFont(raw.bold, { subset: true }),
        doc.embedFont(raw.devanagari, { subset: true }),
      ]);
      return { regular, bold, devanagari, unicodeSupported: true };
    }
    const [regular, bold] = await Promise.all([
      doc.embedFont(raw.regular, { subset: true }),
      doc.embedFont(raw.bold, { subset: true }),
    ]);
    return { regular, bold, devanagari: regular, unicodeSupported: true };
  }
  const [regular, bold] = await Promise.all([
    doc.embedFont(StandardFonts.Helvetica),
    doc.embedFont(StandardFonts.HelveticaBold),
  ]);
  return { regular, bold, devanagari: regular, unicodeSupported: false };
}

function sanitizeText(text: string, unicodeSupported: boolean): string {
  const cleaned = (text || "").replace(/[\r\n\t]+/g, " ").trim();
  if (unicodeSupported) {
    // Strip control chars and unsupported emoji/surrogates while preserving Latin, ₹, and Devanagari
    return cleaned.replace(/[\u0000-\u001F\u007F]|[\uD800-\uDFFF]/g, "");
  }
  return cleaned
    .replace(/₹/g, "Rs. ")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .trim();
}

function splitScriptRuns(
  text: string,
): Array<{ text: string; isDevanagari: boolean }> {
  const runs: Array<{ text: string; isDevanagari: boolean }> = [];
  let current = "";
  let currentDeva = false;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isDeva = code >= 0x0900 && code <= 0x097f;
    if (current.length === 0) {
      current = ch;
      currentDeva = isDeva;
    } else if (isDeva === currentDeva) {
      current += ch;
    } else {
      runs.push({ text: current, isDevanagari: currentDeva });
      current = ch;
      currentDeva = isDeva;
    }
  }
  if (current.length > 0) {
    runs.push({ text: current, isDevanagari: currentDeva });
  }
  return runs;
}

function measureMixedText(
  fonts: FontSet,
  text: string,
  size: number,
  bold = false,
): number {
  const safe = sanitizeText(text, fonts.unicodeSupported);
  const baseFont = bold ? fonts.bold : fonts.regular;
  if (!fonts.unicodeSupported) {
    return baseFont.widthOfTextAtSize(safe, size);
  }
  let total = 0;
  for (const run of splitScriptRuns(safe)) {
    const f = run.isDevanagari ? fonts.devanagari : baseFont;
    total += f.widthOfTextAtSize(run.text, size);
  }
  return total;
}

function drawMixedText(
  page: PDFPage,
  fonts: FontSet,
  text: string,
  opts: {
    x: number;
    y: number;
    size: number;
    bold?: boolean;
    color: RGB;
    align?: "left" | "right";
  },
): void {
  const safe = sanitizeText(text, fonts.unicodeSupported);
  if (!safe) return;
  const baseFont = opts.bold ? fonts.bold : fonts.regular;
  let cursorX =
    opts.align === "right"
      ? opts.x - measureMixedText(fonts, safe, opts.size, opts.bold)
      : opts.x;

  for (const run of splitScriptRuns(safe)) {
    const f = run.isDevanagari ? fonts.devanagari : baseFont;
    page.drawText(run.text, {
      x: cursorX,
      y: opts.y,
      size: opts.size,
      font: f,
      color: opts.color,
    });
    cursorX += f.widthOfTextAtSize(run.text, opts.size);
  }
}

export function pdfMoney(
  amount: number,
  currency: string,
  unicodeSupported = true,
): string {
  const code = (currency || "INR").trim().toUpperCase();
  const locale = code === "INR" ? "en-IN" : "en-US";
  const formatted = roundMoney(amount).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (code === "INR") {
    return unicodeSupported ? `₹${formatted}` : `Rs. ${formatted}`;
  }
  return `${code} ${formatted}`;
}

function slipPdfMoney(
  amount: number,
  currency: string,
  unicodeSupported = true,
): string {
  const code = (currency || "INR").trim().toUpperCase();
  const locale = code === "INR" ? "en-IN" : "en-US";
  const formatted = roundMoney(amount).toLocaleString(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  if (code === "INR") {
    return unicodeSupported ? `₹${formatted}` : `Rs. ${formatted}`;
  }
  return `${code} ${formatted}`;
}

function roundedRectPath(w: number, h: number, r: number): string {
  const cr = Math.min(r, w / 2, h / 2);
  return [
    `M ${cr} 0`,
    `L ${w - cr} 0`,
    `Q ${w} 0 ${w} ${cr}`,
    `L ${w} ${h - cr}`,
    `Q ${w} ${h} ${w - cr} ${h}`,
    `L ${cr} ${h}`,
    `Q 0 ${h} 0 ${h - cr}`,
    `L 0 ${cr}`,
    `Q 0 0 ${cr} 0`,
    "Z",
  ].join(" ");
}

function topRoundedBarPath(w: number, h: number, r: number): string {
  const cr = Math.min(r, w / 2, h);
  return [
    `M ${cr} 0`,
    `L ${w - cr} 0`,
    `Q ${w} 0 ${w} ${cr}`,
    `L ${w} ${h}`,
    `L 0 ${h}`,
    `L 0 ${cr}`,
    `Q 0 0 ${cr} 0`,
    "Z",
  ].join(" ");
}

function wrapMixedText(
  fonts: FontSet,
  text: string,
  size: number,
  maxWidth: number,
  bold = false,
): string[] {
  const safe = sanitizeText(text, fonts.unicodeSupported);
  if (!safe) return [];
  const words = safe.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureMixedText(fonts, candidate, size, bold) <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRichSegments(
  page: PDFPage,
  fonts: FontSet,
  x: number,
  y: number,
  size: number,
  segments: Array<{ text: string; color: RGB; bold?: boolean }>,
): void {
  let cursorX = x;
  const spaceW = fonts.regular.widthOfTextAtSize(" ", size);
  for (const seg of segments) {
    const raw = (seg.text || "").replace(/[\r\n\t]+/g, " ");
    if (!raw) continue;
    const leadingSpaces = raw.length - raw.trimStart().length;
    const trailingSpaces = raw.length - raw.trimEnd().length;
    const safe = sanitizeText(raw, fonts.unicodeSupported);
    cursorX += leadingSpaces * spaceW;
    if (safe) {
      drawMixedText(page, fonts, safe, {
        x: cursorX,
        y,
        size,
        bold: seg.bold,
        color: seg.color,
      });
      cursorX += measureMixedText(fonts, safe, size, seg.bold);
    }
    cursorX += trailingSpaces * spaceW;
  }
}

function hexToRgb(hex: string | undefined) {
  const clean = (hex || "#f97316").replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return rgb(0.976, 0.451, 0.086);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

async function fetchImageBytes(
  imageUrl: string,
): Promise<{ contentType: string; bytes: Uint8Array } | null> {
  try {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { contentType, bytes };
  } catch {
    return null;
  }
}

async function tryEmbedImage(
  doc: PDFDocument,
  imageUrl?: string | null,
  imageBytesCache?: PdfImageBytesCache,
): Promise<PDFImage | null> {
  if (!imageUrl || !/^https:\/\//i.test(imageUrl)) return null;
  try {
    let pending = imageBytesCache?.get(imageUrl);
    if (!pending) {
      pending = fetchImageBytes(imageUrl);
      imageBytesCache?.set(imageUrl, pending);
    }
    const cached = await pending;
    if (!cached) return null;
    if (cached.contentType.includes("png")) return await doc.embedPng(cached.bytes);
    if (
      cached.contentType.includes("jpeg") ||
      cached.contentType.includes("jpg")
    ) {
      return await doc.embedJpg(cached.bytes);
    }
    return null;
  } catch {
    return null;
  }
}

function resolveDocumentBranding(
  status: string,
  snapshot?: Partial<BrandingSnapshot> | null,
  fallbackBranding?: Partial<BrandingSnapshot>,
): Partial<BrandingSnapshot> {
  // Issued, paid, or cancelled documents preserve their immutable snapshot
  if (
    status !== "draft" &&
    snapshot &&
    typeof snapshot.business_name === "string" &&
    snapshot.business_name.trim().length > 0
  ) {
    return snapshot;
  }
  return {
    ...fallbackBranding,
    ...(snapshot ?? {}),
  };
}

export function buildInvoiceFilename(invoice: {
  invoice_number: string;
  customer_name: string;
}): string {
  const num = invoice.invoice_number.replace(/[^a-zA-Z0-9_-]/g, "-");
  const cust = invoice.customer_name
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${num}${cust ? `-${cust}` : ""}.pdf`;
}

export function buildSalarySlipFilename(slip: {
  pay_month: number;
  pay_year: number;
  employee_snapshot?: Record<string, unknown>;
  slip_number: string;
}): string {
  const monthName = MONTH_NAMES[(slip.pay_month || 1) - 1] ?? "Month";
  const empCode = String(
    slip.employee_snapshot?.employee_code ?? slip.slip_number,
  ).replace(/[^a-zA-Z0-9_-]/g, "");
  return `Salary-Slip-${monthName}-${slip.pay_year}-${empCode}.pdf`;
}

async function drawSignatureAndStamp(
  doc: PDFDocument,
  page: PDFPage,
  fonts: FontSet,
  branding: Partial<BrandingSnapshot>,
  y: number,
  dark: RGB,
  muted: RGB,
  border: RGB,
  imageBytesCache?: PdfImageBytesCache,
): Promise<number> {
  const [sigImg, stampImg] = await Promise.all([
    tryEmbedImage(doc, branding.authorized_signature_url, imageBytesCache),
    tryEmbedImage(doc, branding.company_stamp_url, imageBytesCache),
  ]);
  if (!sigImg && !stampImg) return y;

  const blockTop = y - 8;
  if (stampImg) {
    const s = stampImg.scaleToFit(72, 46);
    page.drawImage(stampImg, {
      x: A4_WIDTH - MARGIN_X - 180,
      y: blockTop - s.height,
      width: s.width,
      height: s.height,
    });
  }
  if (sigImg) {
    const s = sigImg.scaleToFit(100, 42);
    page.drawImage(sigImg, {
      x: A4_WIDTH - MARGIN_X - s.width,
      y: blockTop - s.height,
      width: s.width,
      height: s.height,
    });
  }
  const labelY = blockTop - 52;
  page.drawLine({
    start: { x: A4_WIDTH - MARGIN_X - 130, y: labelY + 10 },
    end: { x: A4_WIDTH - MARGIN_X, y: labelY + 10 },
    thickness: 0.6,
    color: border,
  });
  drawMixedText(page, fonts, "Authorized Signatory", {
    x: A4_WIDTH - MARGIN_X,
    y: labelY,
    size: 8,
    color: muted,
    align: "right",
  });
  void dark;
  return labelY - 12;
}

export async function generateInvoicePdf(
  invoice: BillingInvoice,
  fallbackBranding?: Partial<BrandingSnapshot>,
  options?: { imageBytesCache?: PdfImageBytesCache },
): Promise<Uint8Array> {
  const branding = resolveDocumentBranding(
    invoice.status,
    invoice.branding_snapshot,
    fallbackBranding,
  );
  const doc = await PDFDocument.create();
  const fonts = await embedFonts(doc, hasDevanagariText([invoice, branding]));
  const templateStyle = branding.template_style ?? "modern";
  const accent =
    templateStyle === "minimal"
      ? rgb(0.12, 0.14, 0.18)
      : hexToRgb(branding.accent_color);
  const dark = rgb(0.09, 0.11, 0.15);
  const muted = rgb(0.42, 0.45, 0.51);
  const border = rgb(0.86, 0.89, 0.92);
  const lightBg = rgb(0.97, 0.98, 0.99);

  const logo = await tryEmbedImage(
    doc,
    branding.logo_url,
    options?.imageBytesCache,
  );

  let page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
  let y = A4_HEIGHT - 44;

  if (templateStyle === "modern") {
    page.drawRectangle({
      x: 0,
      y: A4_HEIGHT - 6,
      width: A4_WIDTH,
      height: 6,
      color: accent,
    });
  } else if (templateStyle === "classic") {
    page.drawRectangle({
      x: MARGIN_X - 8,
      y: A4_HEIGHT - 126,
      width: CONTENT_WIDTH + 16,
      height: 94,
      borderColor: border,
      borderWidth: 1,
      color: lightBg,
    });
    y = A4_HEIGHT - 50;
  }

  if (logo) {
    const scaled = logo.scaleToFit(90, 40);
    page.drawImage(logo, {
      x: MARGIN_X,
      y: y - scaled.height + 10,
      width: scaled.width,
      height: scaled.height,
    });
    y -= scaled.height + 6;
  }

  drawMixedText(page, fonts, branding.business_name || "Organization", {
    x: MARGIN_X,
    y,
    size: 15.5,
    bold: true,
    color: dark,
  });

  drawMixedText(page, fonts, (invoice.title || "INVOICE").toUpperCase(), {
    x: A4_WIDTH - MARGIN_X,
    y,
    size: 17,
    bold: true,
    color: accent,
    align: "right",
  });

  y -= 16;
  const orgLines = [
    branding.address,
    [branding.phone, branding.email].filter(Boolean).join(" | "),
    branding.gstin ? `GSTIN: ${branding.gstin}` : "",
    branding.pan ? `PAN: ${branding.pan}` : "",
  ].filter(Boolean) as string[];

  for (const line of orgLines.slice(0, 4)) {
    drawMixedText(page, fonts, line, {
      x: MARGIN_X,
      y,
      size: 8.5,
      color: muted,
    });
    y -= 11.5;
  }

  let metaY = A4_HEIGHT - (logo ? 96 : templateStyle === "classic" ? 68 : 62);
  const metaRows = [
    `Invoice No: ${invoice.invoice_number}`,
    `Issue Date: ${invoice.issue_date}`,
    `Due Date: ${invoice.due_date}`,
    `Status: ${invoice.status.replace("_", " ").toUpperCase()}`,
  ];
  for (const m of metaRows) {
    drawMixedText(page, fonts, m, {
      x: A4_WIDTH - MARGIN_X,
      y: metaY,
      size: 9,
      color: dark,
      align: "right",
    });
    metaY -= 12.5;
  }

  y = Math.min(y, metaY) - 12;
  if (templateStyle !== "classic") {
    page.drawLine({
      start: { x: MARGIN_X, y },
      end: { x: A4_WIDTH - MARGIN_X, y },
      thickness: templateStyle === "minimal" ? 0.5 : 1,
      color: border,
    });
  }

  // Bill To block
  y -= 20;
  drawMixedText(page, fonts, "BILL TO", {
    x: MARGIN_X,
    y,
    size: 8,
    bold: true,
    color: muted,
  });
  y -= 14;
  drawMixedText(page, fonts, invoice.customer_name, {
    x: MARGIN_X,
    y,
    size: 11.5,
    bold: true,
    color: dark,
  });
  y -= 13;
  const custLines = [
    invoice.customer_address,
    [invoice.customer_phone, invoice.customer_email].filter(Boolean).join(" | "),
    invoice.customer_gstin ? `GSTIN: ${invoice.customer_gstin}` : "",
  ].filter(Boolean) as string[];

  for (const line of custLines) {
    drawMixedText(page, fonts, line, {
      x: MARGIN_X,
      y,
      size: 8.8,
      color: muted,
    });
    y -= 12;
  }

  y -= 10;

  const drawItemsHeader = (p: PDFPage, startY: number): number => {
    if (templateStyle === "minimal") {
      p.drawLine({
        start: { x: MARGIN_X, y: startY },
        end: { x: A4_WIDTH - MARGIN_X, y: startY },
        thickness: 0.7,
        color: dark,
      });
      p.drawLine({
        start: { x: MARGIN_X, y: startY - 19 },
        end: { x: A4_WIDTH - MARGIN_X, y: startY - 19 },
        thickness: 0.7,
        color: dark,
      });
    } else {
      p.drawRectangle({
        x: MARGIN_X,
        y: startY - 18,
        width: CONTENT_WIDTH,
        height: 22,
        color: lightBg,
        borderColor: border,
        borderWidth: 0.5,
      });
    }
    drawMixedText(p, fonts, "#", { x: MARGIN_X + 8, y: startY - 11, size: 8.5, bold: true, color: muted });
    drawMixedText(p, fonts, "ITEM / DESCRIPTION", { x: MARGIN_X + 28, y: startY - 11, size: 8.5, bold: true, color: muted });
    drawMixedText(p, fonts, "QTY", { x: MARGIN_X + 295, y: startY - 11, size: 8.5, bold: true, color: muted });
    drawMixedText(p, fonts, "RATE", { x: MARGIN_X + 345, y: startY - 11, size: 8.5, bold: true, color: muted });
    drawMixedText(p, fonts, "TAX", { x: MARGIN_X + 415, y: startY - 11, size: 8.5, bold: true, color: muted });
    drawMixedText(p, fonts, "AMOUNT", { x: A4_WIDTH - MARGIN_X - 6, y: startY - 11, size: 8.5, bold: true, color: muted, align: "right" });
    return startY - 26;
  };

  y = drawItemsHeader(page, y);

  const items = invoice.items ?? [];
  items.forEach((item, idx) => {
    if (y < 140) {
      page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
      y = A4_HEIGHT - 44;
      y = drawItemsHeader(page, y);
    }

    drawMixedText(page, fonts, String(idx + 1), {
      x: MARGIN_X + 8,
      y,
      size: 9,
      color: muted,
    });
    drawMixedText(page, fonts, item.name.slice(0, 44), {
      x: MARGIN_X + 28,
      y,
      size: 9.5,
      bold: true,
      color: dark,
    });
    drawMixedText(page, fonts, String(item.quantity), {
      x: MARGIN_X + 295,
      y,
      size: 9,
      color: dark,
    });
    drawMixedText(
      page,
      fonts,
      pdfMoney(item.unit_price, invoice.currency, fonts.unicodeSupported),
      {
        x: MARGIN_X + 340,
        y,
        size: 8.5,
        color: dark,
      },
    );
    drawMixedText(page, fonts, `${item.tax_rate ?? 0}%`, {
      x: MARGIN_X + 415,
      y,
      size: 8.5,
      color: muted,
    });
    drawMixedText(
      page,
      fonts,
      pdfMoney(item.line_total, invoice.currency, fonts.unicodeSupported),
      {
        x: A4_WIDTH - MARGIN_X - 6,
        y,
        size: 9,
        bold: true,
        color: dark,
        align: "right",
      },
    );

    if (item.description) {
      y -= 11;
      drawMixedText(page, fonts, item.description.slice(0, 62), {
        x: MARGIN_X + 28,
        y,
        size: 8,
        color: muted,
      });
    }

    y -= 14;
    page.drawLine({
      start: { x: MARGIN_X, y: y + 4 },
      end: { x: A4_WIDTH - MARGIN_X, y: y + 4 },
      thickness: 0.5,
      color: border,
    });
    y -= 6;
  });

  if (y < 200) {
    page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
    y = A4_HEIGHT - 60;
  }

  y -= 6;
  const u = fonts.unicodeSupported;
  const totalLines: Array<[string, string, boolean?]> = [
    ["Subtotal", pdfMoney(invoice.subtotal, invoice.currency, u)],
  ];
  if (invoice.discount_amount > 0) {
    totalLines.push(["Discount", `-${pdfMoney(invoice.discount_amount, invoice.currency, u)}`]);
  }
  if (invoice.gst_mode === "cgst_sgst" && invoice.tax_amount > 0) {
    totalLines.push(["CGST", pdfMoney(invoice.cgst_amount, invoice.currency, u)]);
    totalLines.push(["SGST", pdfMoney(invoice.sgst_amount, invoice.currency, u)]);
  } else if (invoice.gst_mode === "igst" && invoice.tax_amount > 0) {
    totalLines.push(["IGST", pdfMoney(invoice.igst_amount, invoice.currency, u)]);
  } else if (invoice.tax_amount > 0) {
    totalLines.push(["Tax", pdfMoney(invoice.tax_amount, invoice.currency, u)]);
  }
  if (invoice.round_off !== 0) {
    totalLines.push(["Round Off", pdfMoney(invoice.round_off, invoice.currency, u)]);
  }
  totalLines.push(["Grand Total", pdfMoney(invoice.grand_total, invoice.currency, u), true]);
  if (invoice.amount_paid > 0) {
    totalLines.push(["Amount Paid", pdfMoney(invoice.amount_paid, invoice.currency, u)]);
    totalLines.push(["Balance Due", pdfMoney(invoice.balance_due, invoice.currency, u), true]);
  }

  for (const [label, val, bold] of totalLines) {
    const sz = bold ? 10.5 : 9;
    drawMixedText(page, fonts, label, {
      x: MARGIN_X + 320,
      y,
      size: sz,
      bold: Boolean(bold),
      color: bold ? dark : muted,
    });
    drawMixedText(page, fonts, val, {
      x: A4_WIDTH - MARGIN_X,
      y,
      size: sz,
      bold: Boolean(bold),
      color: bold ? accent : dark,
      align: "right",
    });
    y -= bold ? 16 : 13;
  }

  y -= 10;
  drawMixedText(
    page,
    fonts,
    `Amount in words: ${amountInWords(invoice.grand_total, invoice.currency)}`,
    { x: MARGIN_X, y, size: 8.5, bold: true, color: dark },
  );

  y = await drawSignatureAndStamp(
    doc,
    page,
    fonts,
    branding,
    y - 12,
    dark,
    muted,
    border,
  );

  if (invoice.notes || invoice.terms_and_conditions || branding.footer_message) {
    y -= 14;
    const footerNote = [
      invoice.notes ? `Notes: ${invoice.notes}` : "",
      invoice.terms_and_conditions ? `Terms: ${invoice.terms_and_conditions}` : "",
      branding.footer_message || "",
    ]
      .filter(Boolean)
      .join(" | ");
    drawMixedText(page, fonts, footerNote.slice(0, 110), {
      x: MARGIN_X,
      y,
      size: 8,
      color: muted,
    });
  }

  return doc.save();
}

export async function generateSalarySlipPdf(
  slip: PayrollSalarySlip,
  fallbackBranding?: Partial<BrandingSnapshot>,
  options?: { imageBytesCache?: PdfImageBytesCache },
): Promise<Uint8Array> {
  const branding = resolveDocumentBranding(
    slip.status,
    slip.branding_snapshot,
    fallbackBranding,
  );
  const doc = await PDFDocument.create();
  const fonts = await embedFonts(doc, hasDevanagariText([slip, branding]));
  const templateStyle = branding.template_style ?? "modern";
  const accent = hexToRgb(branding.accent_color);
  const slate900 = rgb(0.059, 0.090, 0.165);
  const slate700 = rgb(0.200, 0.255, 0.333);
  const slate600 = rgb(0.278, 0.333, 0.412);
  const slate500 = rgb(0.392, 0.455, 0.545);
  const slate400 = rgb(0.580, 0.639, 0.722);
  const slate300 = rgb(0.796, 0.835, 0.882);
  const slate200 = rgb(0.886, 0.910, 0.941);
  const slate100 = rgb(0.945, 0.961, 0.976);
  const slate50 = rgb(0.973, 0.980, 0.988);
  const white = rgb(1, 1, 1);
  const headingColor = templateStyle === "minimal" ? slate900 : accent;

  const [logo, sigImg, stampImg] = await Promise.all([
    tryEmbedImage(doc, branding.logo_url, options?.imageBytesCache),
    tryEmbedImage(
      doc,
      branding.authorized_signature_url,
      options?.imageBytesCache,
    ),
    tryEmbedImage(doc, branding.company_stamp_url, options?.imageBytesCache),
  ]);

  const cardX = 32;
  const cardW = A4_WIDTH - cardX * 2;
  const cardPad = 26;
  const innerX = cardX + cardPad;
  const innerW = cardW - cardPad * 2;
  const innerRight = innerX + innerW;
  const cardRadius = 8;

  const monthName = MONTH_NAMES[(slip.pay_month || 1) - 1] ?? "Month";
  const orgName = branding.business_name || "Organization";
  const addressLines = branding.address
    ? wrapMixedText(fonts, branding.address, 8.5, 240)
    : [];
  const logoScaled = logo ? logo.scaleToFit(76, 32) : null;

  const leftHeaderH =
    (logoScaled ? logoScaled.height + 6 : 0) +
    18 +
    addressLines.length * 11.5;
  const rightHeaderH = 16 + 13 + 12;
  const headerBodyH = Math.max(leftHeaderH, rightHeaderH);
  const classicPad = templateStyle === "classic" ? 14 : 0;
  const headerBlockH = headerBodyH + (templateStyle === "classic" ? 28 : 14);

  const emp = slip.employee_snapshot ?? {};
  const empBoxH = 66;
  const earnings = (slip.items ?? []).filter((i) => i.component_type === "earning");
  const deductions = (slip.items ?? []).filter((i) => i.component_type === "deduction");
  const rowCount = Math.max(earnings.length, deductions.length, 1);
  const tableHeaderH = 26;
  const rowH = 24;
  const tablesBlockH = tableHeaderH + rowCount * rowH;

  const u = fonts.unicodeSupported;
  const wordsText = amountInWords(slip.net_pay, "INR");
  const wordsLines = wrapMixedText(fonts, wordsText, 8.2, 270);
  const netPayBoxH = Math.max(58, 34 + wordsLines.length * 11);
  const hasSignatory = Boolean(sigImg || stampImg);
  const signatoryBlockH = hasSignatory ? 72 : 0;

  const topBarH = templateStyle === "modern" ? 6.5 : 0;
  const topPad = 24;
  const bottomPad = 24;
  const gapsH = 16 + 16 + 16 + (hasSignatory ? 14 : 0);
  const totalContentH =
    topBarH +
    topPad +
    headerBlockH +
    gapsH +
    empBoxH +
    tablesBlockH +
    netPayBoxH +
    signatoryBlockH +
    bottomPad;

  const cardTopY = A4_HEIGHT - 32;
  const cardH = Math.min(totalContentH, A4_HEIGHT - 64);

  const page = doc.addPage([A4_WIDTH, A4_HEIGHT]);

  // Outer rounded card matching SalarySlipA4Preview
  page.drawSvgPath(roundedRectPath(cardW, cardH, cardRadius), {
    x: cardX,
    y: cardTopY,
    color: white,
    borderColor: slate200,
    borderWidth: 0.9,
  });

  // Top orange accent bar (modern template)
  if (templateStyle === "modern") {
    page.drawSvgPath(topRoundedBarPath(cardW, topBarH, cardRadius), {
      x: cardX,
      y: cardTopY,
      color: accent,
    });
  }

  let y = cardTopY - topBarH - topPad;

  // Header container (classic template gets rounded slate box)
  if (templateStyle === "classic") {
    page.drawSvgPath(roundedRectPath(innerW, headerBlockH, 6), {
      x: innerX,
      y: y + 8,
      color: slate50,
      borderColor: slate300,
      borderWidth: 0.8,
    });
    y -= 6;
  }

  const headerStartY = y;
  let leftY = headerStartY;
  const leftTextX = innerX + classicPad;
  const rightTextX = innerRight - classicPad;

  if (logo && logoScaled) {
    page.drawImage(logo, {
      x: leftTextX,
      y: leftY - logoScaled.height,
      width: logoScaled.width,
      height: logoScaled.height,
    });
    leftY -= logoScaled.height + 16;
  } else {
    leftY -= 12;
  }

  drawMixedText(page, fonts, orgName, {
    x: leftTextX,
    y: leftY,
    size: 14.5,
    bold: true,
    color: slate900,
  });
  leftY -= 13;

  for (const line of addressLines) {
    drawMixedText(page, fonts, line, {
      x: leftTextX,
      y: leftY,
      size: 8.5,
      color: slate500,
    });
    leftY -= 11.5;
  }

  // Right header: SALARY SLIP · MONTH YEAR, Slip Number, Issue Date
  let rightY = headerStartY - 12;
  drawMixedText(
    page,
    fonts,
    `SALARY SLIP · ${monthName.toUpperCase()} ${slip.pay_year}`,
    {
      x: rightTextX,
      y: rightY,
      size: 12,
      bold: true,
      color: headingColor,
      align: "right",
    },
  );
  rightY -= 14;
  drawMixedText(page, fonts, slip.slip_number || "AUTO-GENERATED", {
    x: rightTextX,
    y: rightY,
    size: 9,
    bold: true,
    color: slate700,
    align: "right",
  });
  rightY -= 13;
  drawMixedText(page, fonts, `Issue Date: ${slip.issue_date}`, {
    x: rightTextX,
    y: rightY,
    size: 9,
    color: slate500,
    align: "right",
  });

  if (templateStyle === "classic") {
    y = headerStartY + 8 - headerBlockH - 16;
  } else {
    y = Math.min(leftY, rightY) - 10;
    page.drawLine({
      start: { x: innerX, y },
      end: { x: innerRight, y },
      thickness: 0.75,
      color: slate200,
    });
    y -= 16;
  }

  // Employee Info Box (rounded slate-50, no border)
  page.drawSvgPath(roundedRectPath(innerW, empBoxH, 6), {
    x: innerX,
    y,
    color: slate50,
  });

  const empCol1X = innerX + 12;
  const empCol2X = innerX + innerW / 2 + 6;
  let empY = y - 18;

  drawRichSegments(page, fonts, empCol1X, empY, 9, [
    { text: "Employee: ", color: slate500 },
    { text: String(emp.full_name ?? "Employee"), color: slate900, bold: true },
  ]);
  drawRichSegments(page, fonts, empCol2X, empY, 9, [
    { text: "Employee ID: ", color: slate500 },
    { text: String(emp.employee_code ?? "—"), color: slate900, bold: true },
  ]);

  empY -= 18;
  drawRichSegments(page, fonts, empCol1X, empY, 9, [
    { text: "Designation: ", color: slate500 },
    { text: String(emp.designation || "—"), color: slate900 },
  ]);
  drawRichSegments(page, fonts, empCol2X, empY, 9, [
    { text: "Department: ", color: slate500 },
    { text: String(emp.department || "—"), color: slate900 },
  ]);

  empY -= 18;
  drawRichSegments(page, fonts, empCol1X, empY, 9, [
    { text: "Working Days: ", color: slate600 },
    { text: String(slip.working_days), color: slate900, bold: true },
    { text: " · Paid Days: ", color: slate600 },
    { text: String(slip.paid_days), color: slate900, bold: true },
    { text: " · LWP: ", color: slate600 },
    { text: String(slip.lwp_days), color: slate900, bold: true },
  ]);

  y -= empBoxH + 16;

  // Earnings & Deductions Side-by-Side Rounded Cards
  const colGap = 14;
  const colW = (innerW - colGap) / 2;
  const leftColX = innerX;
  const rightColX = innerX + colW + colGap;

  const drawComponentCard = (
    boxX: number,
    title: string,
    items: typeof earnings,
    emptyText: string,
  ) => {
    // Card background + top header strip
    page.drawSvgPath(roundedRectPath(colW, tablesBlockH, 6), {
      x: boxX,
      y,
      color: white,
      borderColor: slate200,
      borderWidth: 0.75,
    });
    page.drawSvgPath(topRoundedBarPath(colW, tableHeaderH, 6), {
      x: boxX,
      y,
      color: slate50,
    });
    // Re-stroke card border cleanly over header fill
    page.drawSvgPath(roundedRectPath(colW, tablesBlockH, 6), {
      x: boxX,
      y,
      borderColor: slate200,
      borderWidth: 0.75,
    });
    page.drawLine({
      start: { x: boxX, y: y - tableHeaderH },
      end: { x: boxX + colW, y: y - tableHeaderH },
      thickness: 0.75,
      color: slate200,
    });
    drawMixedText(page, fonts, title, {
      x: boxX + 12,
      y: y - 16.5,
      size: 8.2,
      bold: true,
      color: slate600,
    });

    if (items.length === 0) {
      drawMixedText(page, fonts, emptyText, {
        x: boxX + 12,
        y: y - tableHeaderH - 15.5,
        size: 9,
        color: slate400,
      });
      return;
    }

    items.forEach((item, idx) => {
      const rowTop = y - tableHeaderH - idx * rowH;
      if (idx > 0) {
        page.drawLine({
          start: { x: boxX + 12, y: rowTop },
          end: { x: boxX + colW - 12, y: rowTop },
          thickness: 0.5,
          color: slate100,
        });
      }
      const textY = rowTop - 15.5;
      drawMixedText(page, fonts, item.label.slice(0, 28), {
        x: boxX + 12,
        y: textY,
        size: 9,
        color: slate900,
      });
      drawMixedText(page, fonts, slipPdfMoney(item.amount, "INR", u), {
        x: boxX + colW - 12,
        y: textY,
        size: 9,
        bold: true,
        color: slate900,
        align: "right",
      });
    });
  };

  drawComponentCard(leftColX, "EARNINGS", earnings, "No earnings");
  drawComponentCard(rightColX, "DEDUCTIONS", deductions, "No deductions");

  y -= tablesBlockH + 16;

  // Net Pay Summary Rounded Card
  page.drawSvgPath(roundedRectPath(innerW, netPayBoxH, 6), {
    x: innerX,
    y,
    color: slate50,
    borderColor: slate200,
    borderWidth: 0.75,
  });

  const netLeftX = innerX + 14;
  const netRightX = innerRight - 14;
  drawRichSegments(page, fonts, netLeftX, y - 20, 9, [
    { text: "Gross: ", color: slate600 },
    { text: slipPdfMoney(slip.gross_earnings, "INR", u), color: slate900, bold: true },
    { text: " · Deductions: ", color: slate600 },
    { text: slipPdfMoney(slip.total_deductions, "INR", u), color: slate900, bold: true },
  ]);

  let wordsY = y - 34;
  for (const wLine of wordsLines) {
    drawMixedText(page, fonts, wLine, {
      x: netLeftX,
      y: wordsY,
      size: 8.2,
      color: slate500,
    });
    wordsY -= 11;
  }

  drawMixedText(page, fonts, "NET PAY", {
    x: netRightX,
    y: y - 18,
    size: 8,
    bold: true,
    color: slate500,
    align: "right",
  });
  drawMixedText(page, fonts, slipPdfMoney(slip.net_pay, "INR", u), {
    x: netRightX,
    y: y - 39,
    size: 16.5,
    bold: true,
    color: headingColor,
    align: "right",
  });

  y -= netPayBoxH + 14;

  // Optional Signature & Stamp (only if configured on branding)
  if (hasSignatory) {
    page.drawLine({
      start: { x: innerX, y },
      end: { x: innerRight, y },
      thickness: 0.5,
      color: slate100,
    });
    const blockTop = y - 8;
    if (stampImg) {
      const s = stampImg.scaleToFit(70, 44);
      page.drawImage(stampImg, {
        x: innerRight - 170,
        y: blockTop - s.height,
        width: s.width,
        height: s.height,
      });
    }
    if (sigImg) {
      const s = sigImg.scaleToFit(96, 38);
      page.drawImage(sigImg, {
        x: innerRight - s.width,
        y: blockTop - s.height,
        width: s.width,
        height: s.height,
      });
    }
    const labelY = blockTop - 50;
    page.drawLine({
      start: { x: innerRight - 120, y: labelY + 10 },
      end: { x: innerRight, y: labelY + 10 },
      thickness: 0.6,
      color: slate300,
    });
    drawMixedText(page, fonts, "Authorized Signatory", {
      x: innerRight,
      y: labelY,
      size: 8,
      color: slate500,
      align: "right",
    });
  }

  void maskBankAccountNumber;
  return doc.save();
}
