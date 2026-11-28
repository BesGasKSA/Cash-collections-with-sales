-- Supabase's own helper public.rls_auto_enable() (an event-trigger function) was callable through
-- /rest/v1/rpc by anon and signed-in roles. Only the database itself needs it, so close it.
do $$ begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;
