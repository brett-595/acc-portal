-- ACC Portal: deliver queued emails through the send-notifications Edge Function.
-- Each workflow step calls kick_notification_sender(), which posts to the
-- function with pg_net (asynchronously, after the transaction commits). A cron
-- job retries every five minutes in case a call was missed or a send failed.
--
-- The function URL is specific to this Supabase project. On another project,
-- update the app_settings row.
create extension if not exists pg_net;
create extension if not exists pg_cron;

insert into public.app_settings (key, value)
values ('notification_function_url', 'https://qvsxbekksedblbxdtzgg.supabase.co/functions/v1/send-notifications')
on conflict (key) do update set value = excluded.value;

select cron.schedule(
  'acc-send-notifications',
  '*/5 * * * *',
  $$select public.kick_notification_sender()$$
);
