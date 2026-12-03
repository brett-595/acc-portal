-- ACC Portal: let the sign-up form check a username before creating the account.
-- Returns only true/false; reveals no other profile data.
create or replace function public.username_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_username ~ '^[A-Za-z0-9_.-]{3,32}$'
     and not exists (select 1 from public.profiles where lower(username) = lower(p_username));
$$;

revoke execute on function public.username_available(text) from public;
grant execute on function public.username_available(text) to anon, authenticated;
