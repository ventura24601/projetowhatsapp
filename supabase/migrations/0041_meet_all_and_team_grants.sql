revoke execute on function public.meet_dash(timestamptz, timestamptz, uuid, text) from public, anon, authenticated;
grant execute on function public.meet_dash(timestamptz, timestamptz, uuid, text) to authenticated, service_role;
