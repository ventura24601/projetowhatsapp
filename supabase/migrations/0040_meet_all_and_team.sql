-- Reuniões: contar todas as reuniões do executivo (não só com cliente) e time (Redes/Black) de cada executivo.

alter table public.meet_settings add column if not exists all_meetings boolean not null default true;
alter table public.meet_executives add column if not exists team text check (team in ('redes', 'black'));

create or replace function public.meet_admin_get()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'settings', (select to_jsonb(s) from public.meet_settings s where id = 1),
    'executives', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'email', x.email, 'active', x.active, 'team', x.team,
        'meetings_30d', (select count(*) from public.meet_audit a where a.executive_id = x.id and a.start_at > now() - interval '30 days'),
        'missed_30d', (select count(*) from public.meet_audit a where a.executive_id = x.id and a.start_at > now() - interval '30 days'
                         and a.status in ('EXECUTIVO_FALTOU', 'NINGUEM_ENTROU')))
        order by x.active desc, x.name) from public.meet_executives x), '[]'::jsonb),
    'presences', (select count(*) from public.meet_presences));
end $$;

create or replace function public.meet_admin_save_settings(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public.meet_settings set
    internal_domains   = case when p ? 'internal_domains'
                              then array(select distinct lower(trim(x)) from jsonb_array_elements_text(p -> 'internal_domains') x where trim(x) <> '')
                              else internal_domains end,
    recipients         = case when p ? 'recipients'
                              then array(select distinct regexp_replace(x, '\D', '', 'g') from jsonb_array_elements_text(p -> 'recipients') x
                                          where length(regexp_replace(x, '\D', '', 'g')) >= 10)
                              else recipients end,
    delivery           = coalesce(nullif(p ->> 'delivery', ''), delivery),
    send_instance      = coalesce(nullif(p ->> 'send_instance', ''), send_instance),
    late_tolerance_min = coalesce(nullif(p ->> 'late_tolerance_min', '')::int, late_tolerance_min),
    min_meeting_min    = coalesce(nullif(p ->> 'min_meeting_min', '')::int, min_meeting_min),
    match_before_min   = coalesce(nullif(p ->> 'match_before_min', '')::int, match_before_min),
    match_after_min    = coalesce(nullif(p ->> 'match_after_min', '')::int, match_after_min),
    report_enabled     = coalesce((p ->> 'report_enabled')::boolean, report_enabled),
    all_meetings       = coalesce((p ->> 'all_meetings')::boolean, all_meetings),
    updated_at         = now()
  where id = 1;
  return public.meet_admin_get();
end $$;

create or replace function public.meet_admin_save_executive(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid; v_email text := lower(trim(p ->> 'email'));
begin
  perform public.require_admin();
  if coalesce(trim(p ->> 'name'), '') = '' then raise exception 'Informe o nome.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail inválido.'; end if;
  if exists (select 1 from public.meet_executives where lower(email) = v_email and id is distinct from v_id) then
    raise exception 'Já existe um executivo com esse e-mail.';
  end if;
  if v_id is null then
    insert into public.meet_executives (name, email, active, team)
    values (trim(p ->> 'name'), v_email, coalesce((p ->> 'active')::boolean, true), nullif(p ->> 'team', '')) returning id into v_id;
  else
    update public.meet_executives set name = trim(p ->> 'name'), email = v_email,
           active = coalesce((p ->> 'active')::boolean, true),
           team = nullif(p ->> 'team', '') where id = v_id;
  end if;
  return jsonb_build_object('id', v_id);
end $$;

drop function if exists public.meet_dash(timestamptz, timestamptz, uuid);
create or replace function public.meet_dash(p_from timestamptz, p_to timestamptz, p_executive uuid default null, p_team text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_prev_from timestamptz := p_from - (p_to - p_from); out jsonb;
begin
  perform public.require_user();

  with base as (
    select a.*, x.name as executive, x.email, x.active, x.team,
           (a.start_at >= p_from) as cur
      from public.meet_audit a join public.meet_executives x on x.id = a.executive_id
     where a.start_at >= v_prev_from and a.start_at < p_to
       and (p_executive is null or a.executive_id = p_executive)
       and (p_team is null or x.team = p_team)
  ),
  agg as (
    select executive_id, cur,
           count(*) filter (where status <> 'REALIZADA_FORA_DA_AGENDA')                         as agendadas,
           count(*) filter (where status in ('REALIZADA', 'REALIZADA_FORA_DA_AGENDA'))          as realizadas,
           count(*) filter (where status = 'REALIZADA_FORA_DA_AGENDA')                          as fora,
           count(*) filter (where status in ('EXECUTIVO_FALTOU', 'NINGUEM_ENTROU'))             as faltas,
           count(*) filter (where status = 'EXECUTIVO_FALTOU')                                  as executivo_faltou,
           count(*) filter (where status = 'NINGUEM_ENTROU')                                    as ninguem_entrou,
           count(*) filter (where status = 'CLIENTE_FALTOU')                                    as cliente_faltou,
           count(*) filter (where status = 'CURTA')                                             as curtas,
           count(*) filter (where late)                                                         as atrasos,
           count(*) filter (where status = 'SEM_DADOS')                                         as sem_dados,
           count(*) filter (where status = 'PENDENTE')                                          as pendentes,
           count(*) filter (where status in ('REALIZADA', 'CURTA', 'CLIENTE_FALTOU'))           as presentes,
           coalesce(sum(together_min) filter (where status in ('REALIZADA', 'REALIZADA_FORA_DA_AGENDA')), 0) as total_min
      from base group by grouping sets ((executive_id, cur), (cur))
  ),
  fmt as (
    select executive_id, cur,
           to_jsonb(agg) - 'executive_id' - 'cur' - 'presentes' || jsonb_build_object(
             'presenca', case when agendadas - sem_dados - pendentes > 0
                              then round(100.0 * presentes / (agendadas - sem_dados - pendentes)) end,
             'media_min', case when realizadas > 0 then round(total_min::numeric / realizadas) end) as s
      from agg
  )
  select jsonb_build_object(
    'team', coalesce((select s from fmt where executive_id is null and cur), '{}'::jsonb),
    'team_prev', coalesce((select s from fmt where executive_id is null and not cur), '{}'::jsonb),
    'executives', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'email', x.email, 'active', x.active, 'team', x.team)
                       || coalesce((select s from fmt f where f.executive_id = x.id and f.cur), '{}'::jsonb)
                       || jsonb_build_object('prev_faltas', (select (s ->> 'faltas')::int from fmt f where f.executive_id = x.id and not f.cur))
                       order by coalesce((select (s ->> 'faltas')::int from fmt f where f.executive_id = x.id and f.cur), 0) desc,
                                coalesce((select (s ->> 'agendadas')::int from fmt f where f.executive_id = x.id and f.cur), 0) desc, x.name)
        from public.meet_executives x
       where (x.active or exists (select 1 from base b where b.executive_id = x.id and b.cur))
         and (p_executive is null or x.id = p_executive)
         and (p_team is null or x.team = p_team)), '[]'::jsonb),
    'by_day', coalesce((
      select jsonb_agg(d order by d ->> 'day') from (
        select jsonb_build_object('day', (start_at at time zone 'America/Sao_Paulo')::date,
                 'realizadas', count(*) filter (where status in ('REALIZADA', 'REALIZADA_FORA_DA_AGENDA', 'CURTA', 'CLIENTE_FALTOU')),
                 'faltas', count(*) filter (where status in ('EXECUTIVO_FALTOU', 'NINGUEM_ENTROU')),
                 'outras', count(*) filter (where status in ('SEM_DADOS', 'PENDENTE'))) as d
          from base where cur group by (start_at at time zone 'America/Sao_Paulo')::date) t), '[]'::jsonb),
    'meetings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', audit_key, 'executive_id', executive_id, 'executive', executive, 'team', team, 'start_at', start_at, 'end_at', end_at,
               'title', title, 'clients', clients, 'status', status, 'exec_joined_at', exec_joined_at, 'late', late,
               'late_min', late_min, 'together_min', together_min, 'participants', details -> 'participants',
               'reason', details ->> 'reason') order by start_at desc)
        from base where cur), '[]'::jsonb),
    'sync', (select jsonb_build_object('at', last_sync_at, 'result', last_sync_result,
                                       'executives', (select count(*) from public.meet_executives where active))
               from public.meet_settings where id = 1)
  ) into out;
  return out;
end $$;
