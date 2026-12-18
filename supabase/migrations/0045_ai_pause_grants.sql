revoke execute on function public.ai_status(), public.set_ai_paused(boolean) from public, anon;
grant execute on function public.ai_status() to authenticated, service_role;
grant execute on function public.set_ai_paused(boolean) to authenticated, service_role;
