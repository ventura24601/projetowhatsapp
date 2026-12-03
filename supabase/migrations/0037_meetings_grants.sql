revoke execute on function
  public.meet_runtime(), public.meet_save_presences(jsonb), public.meet_save_scheduled(uuid, timestamptz, timestamptz, jsonb),
  public.meet_save_audit(timestamptz, timestamptz, jsonb), public.meet_log(text, jsonb), public.meet_week(timestamptz, timestamptz),
  public.meet_admin_get(), public.meet_admin_save_settings(jsonb), public.meet_admin_save_executive(jsonb),
  public.meet_admin_delete_executive(uuid)
  from public, anon, authenticated;

grant execute on function
  public.meet_runtime(), public.meet_save_presences(jsonb), public.meet_save_scheduled(uuid, timestamptz, timestamptz, jsonb),
  public.meet_save_audit(timestamptz, timestamptz, jsonb), public.meet_log(text, jsonb), public.meet_week(timestamptz, timestamptz)
  to service_role;

grant execute on function
  public.meet_admin_get(), public.meet_admin_save_settings(jsonb), public.meet_admin_save_executive(jsonb),
  public.meet_admin_delete_executive(uuid)
  to authenticated, service_role;
