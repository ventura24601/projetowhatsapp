revoke execute on function public.meet_dash(timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.meet_dash(timestamptz, timestamptz, uuid) to authenticated, service_role;
