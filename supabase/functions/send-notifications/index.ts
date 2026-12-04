// ACC Portal: deliver queued emails from public.notifications.
//
// Called by the database (pg_net) whenever a workflow step queues an email,
// and every five minutes by pg_cron as a retry. It takes no input and only
// sends what is already queued, so it needs no caller authentication
// (deploy with verify_jwt = false).
//
// Secrets (Supabase dashboard > Edge Functions > Secrets):
//   RESEND_API_KEY  API key from resend.com
//   EMAIL_FROM      Sender, e.g. "ACC Portal <acc@yourdomain.com>" (domain verified in Resend)
//   PORTAL_URL      Optional. Defaults to the GitHub Pages address.
// Until RESEND_API_KEY and EMAIL_FROM are set, emails stay queued and nothing is sent.
import { createClient } from 'npm:@supabase/supabase-js@2';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const EMAIL_FROM = Deno.env.get('EMAIL_FROM');
const PORTAL_URL = (Deno.env.get('PORTAL_URL') ?? 'https://brett-595.github.io/acc-portal/').replace(/#.*$/, '');
const MAX_ATTEMPTS = 5;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Notification = {
  id: number;
  recipient_email: string;
  subject: string;
  body: string;
  link_path: string | null;
  attempts: number;
};

Deno.serve(async () => {
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  if (!RESEND_API_KEY || !EMAIL_FROM) {
    const { count } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending');
    return json({ configured: false, pending: count ?? 0, message: 'Set RESEND_API_KEY and EMAIL_FROM to send email.' });
  }

  const { data: batch, error } = await supabase.rpc('claim_notifications', { p_limit: 25 });
  if (error) return json({ error: error.message }, 500);

  let sent = 0;
  let failed = 0;
  for (const n of (batch ?? []) as Notification[]) {
    const link = n.link_path ? `${PORTAL_URL}${n.link_path}` : PORTAL_URL;
    const text = `${n.body}\n\nOpen the ACC Portal: ${link}\n\nThis is an automated message from the ACC Portal.`;
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: EMAIL_FROM, to: [n.recipient_email], subject: n.subject, text }),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 500)}`);
      await supabase
        .from('notifications')
        .update({ status: 'sent', sent_at: new Date().toISOString(), last_error: null, locked_at: null })
        .eq('id', n.id);
      sent++;
    } catch (err) {
      await supabase
        .from('notifications')
        .update({
          status: n.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
          last_error: String(err instanceof Error ? err.message : err),
          locked_at: null,
        })
        .eq('id', n.id);
      failed++;
    }
  }
  return json({ configured: true, sent, failed });
});
