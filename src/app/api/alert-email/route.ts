import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";

export const runtime = "nodejs";
const rupees = (p: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(p / 100);

/** Tells Settings whether this copy of Veyra can send email. */
export const GET = () => Response.json({ ready: !!(process.env.SMTP_USER && process.env.SMTP_PASS) });

/** Emails a user their own new budget alerts. Uses the caller's rights, so it can only ever see their rows. */
export async function POST(req: Request) {
  const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: key, SMTP_USER, SMTP_PASS, SMTP_HOST = "smtp.gmail.com", SMTP_FROM, APP_URL = "" } = process.env;
  if (!url || !key || !SMTP_USER || !SMTP_PASS) return Response.json({ error: "Email alerts are not set up" }, { status: 503 });
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return Response.json({ error: "Sign in first" }, { status: 401 });
  const sb = createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user?.email) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const mailer = nodemailer.createTransport({ host: SMTP_HOST, port: 465, secure: true, auth: { user: SMTP_USER, pass: SMTP_PASS } });
  const from = SMTP_FROM ?? `Veyra <${SMTP_USER}>`;
  if (body?.hello === true) {
    // Sent when the user turns email alerts on, so they know straight away that it works.
    try {
      await mailer.sendMail({ from, to: user.email, subject: "Veyra email alerts are on", text: `You will get an email when your spending reaches 70%, 90% or goes over a budget.\n\nTurn these emails off or snooze them: ${APP_URL}/settings` });
      return Response.json({ sent: 1 });
    } catch { return Response.json({ error: "The email could not be sent" }, { status: 502 }); }
  }
  const ids: unknown = body?.ids;
  if (!Array.isArray(ids) || ids.length > 20 || !ids.every((i) => typeof i === "string")) return Response.json({ error: "Bad request" }, { status: 400 });
  const { data: settings } = await sb.from("settings").select("email_alerts").single();
  if (!settings?.email_alerts) return Response.json({ sent: 0 });

  let sent = 0;
  for (const id of ids) {
    // Claiming the alert first means two devices cannot both send it.
    const { data: a } = await sb.from("alerts").update({ emailed_at: new Date().toISOString() }).eq("id", id).is("emailed_at", null).select("*, categories(name)").maybeSingle();
    if (!a) continue;
    const name = String(a.category_id ? a.categories?.name ?? "A category" : "Your whole monthly budget").replace(/[\r\n]/g, " ");
    const line = a.threshold === 100 ? `${name} is ${rupees(a.spent - a.limit_amount)} over budget` : `${name} has reached ${a.threshold}% of its budget`;
    try {
      await mailer.sendMail({
        from, to: user.email, subject: line,
        text: `${line}.\n\nSpent: ${rupees(a.spent)}\nLimit: ${rupees(a.limit_amount)}\nBased on records up to ${a.data_as_of}.\n\nSee the expenses: ${APP_URL}/spending\nTurn off or snooze these emails: ${APP_URL}/settings`,
      });
      sent++;
    } catch {
      await sb.from("alerts").update({ emailed_at: null }).eq("id", id);
      return Response.json({ sent, error: "The email could not be sent" }, { status: 502 });
    }
  }
  return Response.json({ sent });
}
