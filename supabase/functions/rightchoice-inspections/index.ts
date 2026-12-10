// BowenBuilder 7.1 inbound mail.
// One Resend address, inspections@xiichaito.resend.app.
// RightChoice subjects stay on the original path. Barrow County mail is
// detected from the envelope, the forwarded body, the subject, or the
// worksheet, then stored on barrow_imports.
// Verifies the Svix signature itself. verify_jwt is false in supabase/config.toml.
// Do not deploy this from the repo until Nick says so.

import { Webhook } from "npm:svix@1.76.1";
import { parseBarrowEmail, routeInboundMail } from "../_shared/barrow-parse.mjs";

const reply = (status: number, message: string) => Response.json({ message }, { status });

function mailText(email: any) {
  return String(email.text || String(email.html || "")
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(?:div|p|tr|h[1-6]|li|td)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&"))
    .slice(0, 250000);
}

function isPdfAttachment(attachment: any) {
  const mime = String(attachment?.content_type || "").toLowerCase();
  const name = String(attachment?.filename || "").toLowerCase();
  return mime === "application/pdf" || name.endsWith(".pdf") || /inspection worksheet/.test(name);
}

async function readLimited(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("size");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function downloadAttachment(api: string, emailId: string, attachmentId: string) {
  const metaResponse = await fetch(
    "https://api.resend.com/emails/receiving/" + emailId + "/attachments/" + attachmentId,
    { headers: { Authorization: "Bearer " + api } }
  );
  if (!metaResponse.ok) throw new Error("metadata");
  const meta = await metaResponse.json();
  if (meta.size > 20971520) throw new Error("size");
  const url = new URL(meta.download_url);
  if (url.protocol !== "https:" || url.hostname !== "cdn.resend.app") throw new Error("host");
  const download = await fetch(url, { redirect: "error" });
  if (!download.ok || !download.body) throw new Error("download");
  const bytes = await readLimited(download.body, 20971520);
  return bytes;
}

async function worksheetText(bytes: Uint8Array) {
  try {
    const unpdf = await import("npm:unpdf@3.0.0");
    const pdf = await unpdf.getDocumentProxy(bytes.slice());
    const extracted = await unpdf.extractText(pdf, { mergePages: true });
    if (pdf?.loadingTask?.destroy) await pdf.loadingTask.destroy();
    const text = extracted?.text;
    const joined = Array.isArray(text) ? text.join("\n") : String(text || "");
    if (joined.trim()) return joined.slice(0, 200000);
  } catch {
    // Fall through to the literal-string scan for uncompressed worksheets.
  }
  const raw = new TextDecoder("latin1").decode(bytes);
  const parts: string[] = [];
  const pattern = /\((?:\\\)|[^)\\])*\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw))) {
    const inner = match[0].slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "")
      .replace(/\\\(/g, "(")
      .replace(/\\\)/g, ")")
      .replace(/\\\\/g, "\\");
    if (/[A-Za-z]{3,}/.test(inner)) parts.push(inner);
  }
  return parts.join("\n").slice(0, 200000);
}

async function ingestBarrow(email: any, emailId: string, api: string, key: string, base: string) {
  const subject = String(email.subject || "");
  const sender = String(email.from || "");
  const body = mailText(email);
  const attachments = Array.isArray(email.attachments) ? email.attachments : [];
  const pdfs = attachments.filter((attachment: any) => {
    const id = String(attachment?.id || "");
    return /^[a-f0-9-]{36}$/i.test(id) && isPdfAttachment(attachment);
  }).slice(0, 5);

  const sheets: string[] = [];
  const downloaded: { attachment: any; bytes: Uint8Array }[] = [];
  for (const attachment of pdfs) {
    const bytes = await downloadAttachment(api, emailId, String(attachment.id));
    downloaded.push({ attachment, bytes });
    const text = await worksheetText(bytes);
    if (text.trim()) sheets.push(text);
  }
  if (pdfs.length && !sheets.length && downloaded.length) {
    // A worksheet downloaded but no text could be read. Keep the body parse
    // and still store the file below. Tyler worksheets are text PDFs; an
    // empty extract is recorded rather than guessed.
  }

  const parsed = parseBarrowEmail({
    subject,
    body,
    worksheet: sheets.join("\n\n")
  }) as Record<string, unknown>;
  parsed.sender_authentication = /barrowcountydonotreply@eplmail\.tylerapp\.com/i.test(sender)
    ? "barrow_sender"
    : "forwarded_by_nick";

  const reportText = [body, sheets.length ? "--- worksheet ---\n" + sheets.join("\n\n") : ""]
    .filter(Boolean)
    .join("\n")
    .slice(0, 250000);

  const save = await fetch(base + "/rest/v1/barrow_imports?on_conflict=email_id", {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      Prefer: "resolution=ignore-duplicates,return=minimal"
    },
    body: JSON.stringify({
      email_id: emailId,
      subject,
      sender,
      report_text: reportText,
      attachments,
      parsed
    })
  });
  if (!save.ok) return reply(502, "Database write failed");

  const files: any[] = [];
  let retry = false;
  for (const item of downloaded) {
    const attachment = item.attachment;
    const id = String(attachment.id);
    const path = emailId + "/" + id + ".pdf";
    try {
      const upload = await fetch(base + "/storage/v1/object/barrow-inspections/" + path, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: "Bearer " + key,
          "Content-Type": "application/pdf",
          "x-upsert": "true"
        },
        body: item.bytes
      });
      if (!upload.ok) throw new Error("upload");
      files.push({
        id,
        filename: String(attachment.filename || "worksheet.pdf"),
        path,
        content_type: "application/pdf",
        size: item.bytes.length
      });
    } catch {
      retry = true;
    }
  }
  const patch = await fetch(base + "/rest/v1/barrow_imports?email_id=eq." + emailId, {
    method: "PATCH",
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ worksheet_files: files })
  });
  if (!patch.ok || retry) return reply(502, "Worksheet transfer incomplete");
  return reply(200, "Queued for review");
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, "POST required");
  const secret = Deno.env.get("RESEND_WEBHOOK_SECRET");
  if (!secret) return reply(503, "Not configured");
  let event: any;
  try {
    const raw = await req.text();
    event = new Webhook(secret).verify(raw, {
      "svix-id": req.headers.get("svix-id") || "",
      "svix-timestamp": req.headers.get("svix-timestamp") || "",
      "svix-signature": req.headers.get("svix-signature") || ""
    });
  } catch {
    return reply(401, "Invalid signature");
  }
  if (event.type !== "email.received") return reply(200, "Ignored event");
  const id = event.data?.email_id;
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) return reply(400, "Invalid email ID");
  try {
    const api = Deno.env.get("RESEND_API_KEY");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const base = Deno.env.get("SUPABASE_URL");
    if (!api || !key || !base) return reply(503, "Not configured");
    const r = await fetch("https://api.resend.com/emails/receiving/" + id + "?html_format=cid", {
      headers: { Authorization: "Bearer " + api }
    });
    if (!r.ok) return reply(502, "Email retrieval failed");
    const e = await r.json();
    const subject = String(e.subject || "");
    const sender = String(e.from || "");
    if (!Array.isArray(e.to) || !e.to.some((x: string) => x.toLowerCase() === "inspections@xiichaito.resend.app")) {
      return reply(200, "Ignored recipient");
    }
    const attachmentNames = (Array.isArray(e.attachments) ? e.attachments : []).map((attachment: any) => String(attachment?.filename || ""));
    const route = routeInboundMail({ subject, from: sender, text: mailText(e), attachmentNames });
    if (route === "rightchoice-unverified") return reply(200, "Ignored unverified sender");
    if (route === "ignore") return reply(200, "Ignored subject");
    if (route === "barrow") return await ingestBarrow(e, id, api, key, base);

    if (!/\bright\s*choice\b/i.test(subject)) return reply(200, "Ignored subject");
    if (!/^(?:[^<>]*<)?nick@bowenhomes\.com>?$/i.test(sender.trim())) return reply(200, "Ignored unverified sender");
    const t = String(e.text || String(e.html || "").replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "").replace(/<\/(?:div|p|tr|h[1-6]|li|td)>|<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")).slice(0, 250000);
    const heading = t.match(/(Pre[\s-]*Insulation|Final)\s+(Reinspect|Inspect)[a-z.]*\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+Report/i);
    const statuses = [...t.matchAll(/^\s*(No\s+Go|Go)\s*$/gim)].map(m => m[1].toLowerCase().replace(/\s+/g, " "));
    const result = statuses.length === 1 ? (statuses[0] === "go" ? "passed" : "failed") : null;
    const parsed = { sender_authentication: "unverified_pending_manual_review", inspection_type: heading?.[1] || null, reinspection: heading ? /^re/i.test(heading[2]) : null, report_date: heading?.[3] || null, result, lot: t.match(/\bLot:\s*(\d+)/i)?.[1] || null, subdivision: subject.match(/(?:Reinspect|Inspect)[a-z.]*\s+(.+?)\s+Lot\s+\d+/i)?.[1] || null, reference: t.match(/reference\s+id\s*#?\s*(\d+)/i)?.[1] || null };
    const save = await fetch(base + "/rest/v1/rightchoice_imports?on_conflict=email_id", { method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ email_id: id, subject, sender, report_text: t, attachments: Array.isArray(e.attachments) ? e.attachments : [], parsed }) });
    if (!save.ok) return reply(502, "Database write failed");

    const photos: any[] = [];
    let retry = false;
    for (const a of (Array.isArray(e.attachments) ? e.attachments : []).slice(0, 30)) {
      const aid = String(a.id || "");
      const mime = String(a.content_type || "").toLowerCase();
      if (!/^[a-f0-9-]{36}$/i.test(aid) || !["image/jpeg", "image/png", "image/webp"].includes(mime)) continue;
      try {
        const ar = await fetch("https://api.resend.com/emails/receiving/" + id + "/attachments/" + aid, { headers: { Authorization: "Bearer " + api } });
        if (!ar.ok) throw Error("metadata");
        const meta = await ar.json();
        if (meta.size > 20971520) continue;
        const url = new URL(meta.download_url);
        if (url.protocol !== "https:" || url.hostname !== "cdn.resend.app") throw Error("host");
        const dl = await fetch(url, { redirect: "error" });
        if (!dl.ok || !dl.body) throw Error("download");
        const reader = dl.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 20971520) { await reader.cancel(); throw Error("size"); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const ext = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "webp";
        const path = id + "/" + aid + "." + ext;
        const up = await fetch(base + "/storage/v1/object/rightchoice-photos/" + path, { method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": mime, "x-upsert": "true" }, body: bytes });
        if (!up.ok) throw Error("upload");
        photos.push({ id: aid, filename: String(a.filename || ""), path, content_type: mime, size });
      } catch { retry = true; }
    }
    const patch = await fetch(base + "/rest/v1/rightchoice_imports?email_id=eq." + id, { method: "PATCH", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ photo_files: photos }) });
    if (!patch.ok || retry) return reply(502, "Photo transfer incomplete");
    return reply(200, "Queued for review");
  } catch {
    return reply(500, "Processing failed");
  }
});
