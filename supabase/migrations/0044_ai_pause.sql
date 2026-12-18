-- Botão para pausar a IA: enquanto pausada, nenhuma análise, revisão de casos ou calibragem nova é enviada ao modelo.
alter table public.app_settings add column if not exists ai_paused boolean not null default false;
alter table public.app_settings add column if not exists ai_paused_at timestamptz;
alter table public.app_settings add column if not exists ai_paused_by text;

-- Estado da pausa (lido pelo painel e pelas rotinas de IA).
create or replace function public.ai_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('paused', ai_paused, 'paused_at', ai_paused_at, 'paused_by', ai_paused_by)
    from public.app_settings where id = 1
$$;

-- Pausa ou retoma (somente admin).
create or replace function public.set_ai_paused(p_paused boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_who text;
begin
  perform public.require_admin();
  select coalesce(nullif(name, ''), email) into v_who from public.user_roles where user_id = auth.uid();
  update public.app_settings
     set ai_paused = p_paused,
         ai_paused_at = case when p_paused then now() else null end,
         ai_paused_by = case when p_paused then coalesce(v_who, auth.jwt() ->> 'email', 'admin') else null end
   where id = 1;
  return public.ai_status();
end $$;
