-- Reuniões internas (mais de N pessoas de um domínio, padrão: mais de 4 @icommarketing.com.br) ficam fora das métricas.
create or replace function pg_temp.patch_fn(p_name text, p_old text, p_new text)
returns void language plpgsql as $$
declare r record; v_src text; n int := 0;
begin
  for r in select p.oid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' and p.proname = p_name loop
    v_src := pg_get_functiondef(r.oid);
    if position(p_old in v_src) > 0 then
      execute replace(v_src, p_old, p_new);
      n := n + 1;
    end if;
  end loop;
  if n = 0 then raise exception 'patch_fn: trecho não encontrado em %', p_name; end if;
end $$;

alter table public.meet_settings add column if not exists internal_meeting_domain text not null default 'icommarketing.com.br';
alter table public.meet_settings add column if not exists internal_meeting_max int not null default 4;

alter table public.meet_audit drop constraint if exists meet_audit_status_check;
alter table public.meet_audit add constraint meet_audit_status_check check (status in ('REALIZADA', 'CURTA', 'EXECUTIVO_FALTOU',
  'CLIENTE_FALTOU', 'NINGUEM_ENTROU', 'SEM_DADOS', 'PENDENTE', 'REALIZADA_FORA_DA_AGENDA', 'INTERNA'));

-- Página: internas não entram em nenhum número; só o total aparece como aviso.
select pg_temp.patch_fn('meet_dash',
  $x$     where a.start_at >= v_prev_from and a.start_at < p_to$x$,
  $x$     where a.start_at >= v_prev_from and a.start_at < p_to and a.status <> 'INTERNA'$x$);
select pg_temp.patch_fn('meet_dash',
  $x$'executives', (select count(*) from public.meet_executives where active))$x$,
  $x$'executives', (select count(*) from public.meet_executives where active),
                                       'internal', (select count(*) from public.meet_audit ia join public.meet_executives ix on ix.id = ia.executive_id
                                                     where ia.status = 'INTERNA' and ia.start_at >= p_from and ia.start_at < p_to
                                                       and (p_executive is null or ia.executive_id = p_executive)
                                                       and (p_team is null or ix.team = p_team)),
                                       'internal_rule', (select jsonb_build_object('domain', internal_meeting_domain, 'max', internal_meeting_max)
                                                          from public.meet_settings where id = 1))$x$);
select pg_temp.patch_fn('meet_week',
  $x$   where a.start_at >= p_from and a.start_at < p_to$x$,
  $x$   where a.start_at >= p_from and a.start_at < p_to and a.status <> 'INTERNA'$x$);
select pg_temp.patch_fn('meet_admin_get',
  $x$interval '30 days'),$x$,
  $x$interval '30 days' and a.status <> 'INTERNA'),$x$);
select pg_temp.patch_fn('meet_admin_save_settings',
  $x$    all_meetings       = coalesce((p ->> 'all_meetings')::boolean, all_meetings),$x$,
  $x$    all_meetings       = coalesce((p ->> 'all_meetings')::boolean, all_meetings),
    internal_meeting_domain = coalesce(nullif(lower(trim(p ->> 'internal_meeting_domain')), ''), internal_meeting_domain),
    internal_meeting_max    = coalesce(nullif(p ->> 'internal_meeting_max', '')::int, internal_meeting_max),$x$);
