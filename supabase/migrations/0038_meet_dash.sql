-- Página de acompanhamento das reuniões dos executivos (substitui o relatório enviado por WhatsApp).

update public.meet_settings set report_enabled = false where id = 1;
alter table public.meet_settings alter column report_enabled set default false;

create or replace function public.meet_dash(p_from timestamptz, p_to timestamptz, p_executive uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_prev_from timestamptz := p_from - (p_to - p_from); out jsonb;
begin
  perform public.require_user();

  with base as (
    select a.*, x.name as executive, x.email, x.active,
           (a.start_at >= p_from) as cur
      from public.meet_audit a join public.meet_executives x on x.id = a.executive_id
     where a.start_at >= v_prev_from and a.start_at < p_to
       and (p_executive is null or a.executive_id = p_executive)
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
      select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'email', x.email, 'active', x.active)
                       || coalesce((select s from fmt f where f.executive_id = x.id and f.cur), '{}'::jsonb)
                       || jsonb_build_object('prev_faltas', (select (s ->> 'faltas')::int from fmt f where f.executive_id = x.id and not f.cur))
                       order by coalesce((select (s ->> 'faltas')::int from fmt f where f.executive_id = x.id and f.cur), 0) desc,
                                coalesce((select (s ->> 'agendadas')::int from fmt f where f.executive_id = x.id and f.cur), 0) desc, x.name)
        from public.meet_executives x
       where (x.active or exists (select 1 from base b where b.executive_id = x.id and b.cur))
         and (p_executive is null or x.id = p_executive)), '[]'::jsonb),
    'by_day', coalesce((
      select jsonb_agg(d order by d ->> 'day') from (
        select jsonb_build_object('day', (start_at at time zone 'America/Sao_Paulo')::date,
                 'realizadas', count(*) filter (where status in ('REALIZADA', 'REALIZADA_FORA_DA_AGENDA', 'CURTA', 'CLIENTE_FALTOU')),
                 'faltas', count(*) filter (where status in ('EXECUTIVO_FALTOU', 'NINGUEM_ENTROU')),
                 'outras', count(*) filter (where status in ('SEM_DADOS', 'PENDENTE'))) as d
          from base where cur group by (start_at at time zone 'America/Sao_Paulo')::date) t), '[]'::jsonb),
    'meetings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', audit_key, 'executive_id', executive_id, 'executive', executive, 'start_at', start_at, 'end_at', end_at,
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
