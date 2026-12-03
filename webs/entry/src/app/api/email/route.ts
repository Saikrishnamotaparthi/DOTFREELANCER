import { NextResponse } from "next/server";
import nodemailer from "nodemailer";
import {
  generateAdminInviteHtml,
  generateAdminRevokeHtml,
  generateEventNotificationHtml,
} from "@/lib/email-template";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPER_ADMIN_EMAIL = "hello@dotfreelancer.in";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface VerifiedCaller {
  email: string;
  isSuperAdmin: boolean;
  isAdmin: boolean;
}

async function verifyCaller(idToken: string): Promise<VerifiedCaller | null> {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!apiKey || !projectId) return null;

  // 1. Verify Firebase ID Token via Identity Toolkit REST API
  const authRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken }),
      cache: "no-store",
    }
  );

  if (!authRes.ok) return null;
  const authData = (await authRes.json()) as {
    users?: Array<{ email?: string }>;
  };
  const email = authData.users?.[0]?.email?.toLowerCase();
  if (!email) return null;

  if (email === SUPER_ADMIN_EMAIL) {
    return { email, isSuperAdmin: true, isAdmin: true };
  }

  // 2. Verify standard admin status via Firestore REST API using caller's ID token
  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents/admin_access/${encodeURIComponent(email)}`;

  const fsRes = await fetch(docUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
    cache: "no-store",
  });

  if (!fsRes.ok) {
    return { email, isSuperAdmin: false, isAdmin: false };
  }

  return { email, isSuperAdmin: false, isAdmin: true };
}

function resolveAppOrigin(request: Request): string {
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // Fallback below
    }
  }
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto") || "https";
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  const url = new URL(request.url);
  return url.origin;
}

type EmailPayload =
  | { type: "admin_invite"; to: string }
  | { type: "admin_revoke"; to: string }
  | {
      type: "event_created";
      eventName: string;
      accessCode: string;
      participantsCount: number;
    };

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get("authorization") || "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1]) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const caller = await verifyCaller(match[1]);
    if (!caller || !caller.isAdmin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = (await request.json()) as Partial<EmailPayload>;
    if (!body || !body.type) {
      return NextResponse.json(
        { error: "Missing notification type" },
        { status: 400 }
      );
    }

    const gmailUser = process.env.GMAIL_USER;
    const gmailPass = process.env.GMAIL_APP_PASSWORD;

    if (!gmailUser || !gmailPass) {
      console.warn("SMTP credentials not configured. Skipping email dispatch.");
      return NextResponse.json(
        { error: "SMTP credentials not configured" },
        { status: 500 }
      );
    }

    const appOrigin = resolveAppOrigin(request);
    let to = "";
    let subject = "";
    let html = "";

    if (body.type === "admin_invite") {
      if (!caller.isSuperAdmin) {
        return NextResponse.json(
          { error: "Only Super Admin can send admin invites" },
          { status: 403 }
        );
      }
      const targetEmail = (body.to || "").trim().toLowerCase();
      if (!EMAIL_REGEX.test(targetEmail)) {
        return NextResponse.json({ error: "Invalid recipient email" }, { status: 400 });
      }
      to = targetEmail;
      subject = "dotentry: Administration Access Granted";
      html = generateAdminInviteHtml(targetEmail, caller.email, appOrigin);
    } else if (body.type === "admin_revoke") {
      if (!caller.isSuperAdmin) {
        return NextResponse.json(
          { error: "Only Super Admin can send admin revocations" },
          { status: 403 }
        );
      }
      const targetEmail = (body.to || "").trim().toLowerCase();
      if (!EMAIL_REGEX.test(targetEmail)) {
        return NextResponse.json({ error: "Invalid recipient email" }, { status: 400 });
      }
      to = targetEmail;
      subject = "dotentry: Administration Access Revoked";
      html = generateAdminRevokeHtml(targetEmail, caller.email);
    } else if (body.type === "event_created") {
      const eventName = (body.eventName || "").trim();
      const accessCode = (body.accessCode || "").trim();
      const participantsCount = Number(body.participantsCount) || 0;
      if (!eventName || !accessCode) {
        return NextResponse.json(
          { error: "Missing eventName or accessCode" },
          { status: 400 }
        );
      }
      to = process.env.CONTACT_TO_EMAIL || gmailUser;
      subject = `dotentry Alert: Event Created - ${eventName}`;
      html = generateEventNotificationHtml(
        eventName,
        accessCode,
        participantsCount,
        caller.email,
        appOrigin
      );
    } else {
      return NextResponse.json(
        { error: "Unsupported notification type" },
        { status: 400 }
      );
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: gmailUser,
        pass: gmailPass,
      },
    });

    const info = await transporter.sendMail({
      from: `"dotentry Validation" <${gmailUser}>`,
      to,
      subject,
      html,
    });

    return NextResponse.json({ success: true, messageId: info.messageId });
  } catch (error: unknown) {
    console.error("SMTP error sending email:", error);
    const message =
      error instanceof Error ? error.message : "Failed to dispatch email via SMTP";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
