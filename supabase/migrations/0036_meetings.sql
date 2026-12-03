-- =====================================================================
-- Monitor de Reuniões dos Executivos (Google Meet) — módulo independente.
-- Só metadados de presença (quem entrou, quando, por quanto tempo); nada é gravado em áudio/vídeo.
-- Fontes: log de auditoria do Meet (Admin SDK Reports API) e agenda dos executivos (Calendar API).
-- O cruzamento é feito em netlify/lib/meetings/match.mjs; aqui ficam dados, configuração e consultas.
-- Não altera nada do monitoramento de grupos.
-- =====================================================================

-- Configuração (linha única) — editável em Cadastros → Reuniões.
create table if not exists public.meet_settings (
  id                 int primary key default 1 check (id = 1),
  internal_domains   text[]  not null default array['icomtv.com.br'],
  recipients         text[]  not null default '{}',          -- WhatsApp com DDI+DDD, ex.: 5511999998888
  delivery           text    not null default 'zapi' check (delivery in ('zapi', 'webhook')),
  send_instance      text    not null default 'black',      -- número (instância Z-API) que envia o relatório
  late_tolerance_min int     not null default 10,
  min_meeting_min    int     not null default 10,
  match_before_min   int     not null default 30,
  match_after_min    int     not null default 60,
  pending_hours      int     not null default 6,
  report_enabled     boolean not null default true,
  last_sync_at       timestamptz,
  last_sync_result   jsonb,
  last_report_at     timestamptz,
  last_report_result jsonb,
  updated_at         timestamptz not null default now()
);
insert into public.meet_settings (id) values (1) on conflict do nothing;

create table if not exists public.meet_executives (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  email      text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists meet_executives_email_uq on public.meet_executives (lower(email));

-- Uma linha por evento call_ended do log (uma pessoa saindo da chamada).
create table if not exists public.meet_presences (
  pkey              text primary key,       -- conference_id | identificador | horário de saída | dispositivo
  conference_id     text,
  meeting_code      text,                   -- normalizado: minúsculas, só letras (abcdefghij)
  identifier        text,
  identifier_type   text,
  display_name      text,
  is_external       boolean,
  organizer_email   text,
  calendar_event_id text,
  device_type       text,
  endpoint_id       text,
  duration_seconds  int not null default 0,
  joined_at         timestamptz not null,
  left_at           timestamptz not null,
  raw               jsonb,
  fetched_at        timestamptz not null default now()
);
create index if not exists meet_presences_code_idx on public.meet_presences (meeting_code, left_at);
create index if not exists meet_presences_conf_idx on public.meet_presences (conference_id);
create index if not exists meet_presences_left_idx on public.meet_presences (left_at);

-- Uma linha por evento de agenda que é reunião com cliente.
create table if not exists public.meet_scheduled (
  id              uuid primary key default gen_random_uuid(),
  executive_id    uuid not null references public.meet_executives(id) on delete cascade,
  event_id        text not null,
  start_at        timestamptz not null,
  end_at          timestamptz not null,
  title           text,
  meeting_code    text,
  link_kind       text not null check (link_kind in ('meet', 'externo')),
  organizer_email text,
  external_org    boolean not null default false,
  clients         jsonb not null default '[]'::jsonb,
  html_link       text,
  fetched_at      timestamptz not null default now(),
  unique (executive_id, event_id)
);
create index if not exists meet_scheduled_start_idx on public.meet_scheduled (start_at);

-- Uma linha por reunião consolidada (agendada ou realizada fora da agenda).
create table if not exists public.meet_audit (
  audit_key        text primary key,       -- executivo | evento da agenda (ou conf: id da conferência)
  executive_id     uuid not null references public.meet_executives(id) on delete cascade,
  event_id         text,
  conference_id    text,
  start_at         timestamptz not null,
  end_at           timestamptz,
  title            text,
  clients          text,
  status           text not null check (status in ('REALIZADA', 'CURTA', 'EXECUTIVO_FALTOU', 'CLIENTE_FALTOU',
                     'NINGUEM_ENTROU', 'SEM_DADOS', 'PENDENTE', 'REALIZADA_FORA_DA_AGENDA')),
  exec_joined_at   timestamptz,
  late             boolean not null default false,
  late_min         int,
  together_min     int not null default 0,
  details          jsonb,
  computed_at      timestamptz not null default now()
);
create index if not exists meet_audit_start_idx on public.meet_audit (start_at);

alter table public.meet_settings   enable row level security;
alter table public.meet_executives enable row level security;
alter table public.meet_presences  enable row level security;
alter table public.meet_scheduled  enable row level security;
alter table public.meet_audit      enable row level security;

-- ---------------- Funções usadas pela sincronização (service role) ----------------

create or replace function public.meet_runtime()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'settings', (select to_jsonb(s) - 'last_sync_result' - 'last_report_result' from public.meet_settings s where id = 1),
    'executives', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'email', lower(email), 'active', active)
                                              order by name) from public.meet_executives), '[]'::jsonb))
$$;

create or replace function public.meet_save_presences(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.meet_presences (pkey, conference_id, meeting_code, identifier, identifier_type, display_name,
    is_external, organizer_email, calendar_event_id, device_type, endpoint_id, duration_seconds, joined_at, left_at, raw, fetched_at)
  select e ->> 'pkey', e ->> 'conference_id', e ->> 'meeting_code', e ->> 'identifier', e ->> 'identifier_type',
         e ->> 'display_name', (e ->> 'is_external')::boolean, e ->> 'organizer_email', e ->> 'calendar_event_id',
         e ->> 'device_type', e ->> 'endpoint_id', coalesce((e ->> 'duration_seconds')::int, 0),
         (e ->> 'joined_at')::timestamptz, (e ->> 'left_at')::timestamptz, e -> 'raw', now()
    from jsonb_array_elements(coalesce(p, '[]'::jsonb)) e
  on conflict (pkey) do update set
    conference_id = excluded.conference_id, meeting_code = excluded.meeting_code, identifier = excluded.identifier,
    identifier_type = excluded.identifier_type, display_name = excluded.display_name, is_external = excluded.is_external,
    organizer_email = excluded.organizer_email, calendar_event_id = excluded.calendar_event_id,
    device_type = excluded.device_type, endpoint_id = excluded.endpoint_id, duration_seconds = excluded.duration_seconds,
    joined_at = excluded.joined_at, left_at = excluded.left_at, raw = excluded.raw, fetched_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Substitui a agenda de um executivo dentro da janela (eventos cancelados somem).
create or replace function public.meet_save_scheduled(p_executive uuid, p_from timestamptz, p_to timestamptz, p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.meet_scheduled
   where executive_id = p_executive and start_at >= p_from and start_at < p_to;
  insert into public.meet_scheduled (executive_id, event_id, start_at, end_at, title, meeting_code, link_kind,
    organizer_email, external_org, clients, html_link)
  select p_executive, e ->> 'event_id', (e ->> 'start_at')::timestamptz, (e ->> 'end_at')::timestamptz, e ->> 'title',
         e ->> 'meeting_code', e ->> 'link_kind', e ->> 'organizer_email', coalesce((e ->> 'external_org')::boolean, false),
         coalesce(e -> 'clients', '[]'::jsonb), e ->> 'html_link'
    from jsonb_array_elements(coalesce(p, '[]'::jsonb)) e
  on conflict (executive_id, event_id) do update set
    start_at = excluded.start_at, end_at = excluded.end_at, title = excluded.title, meeting_code = excluded.meeting_code,
    link_kind = excluded.link_kind, organizer_email = excluded.organizer_email, external_org = excluded.external_org,
    clients = excluded.clients, html_link = excluded.html_link, fetched_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Substitui a auditoria consolidada da janela (o cruzamento é refeito a cada execução).
create or replace function public.meet_save_audit(p_from timestamptz, p_to timestamptz, p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.meet_audit where start_at >= p_from and start_at < p_to;
  insert into public.meet_audit (audit_key, executive_id, event_id, conference_id, start_at, end_at, title, clients,
    status, exec_joined_at, late, late_min, together_min, details, computed_at)
  select e ->> 'audit_key', (e ->> 'executive_id')::uuid, e ->> 'event_id', e ->> 'conference_id',
         (e ->> 'start_at')::timestamptz, (e ->> 'end_at')::timestamptz, e ->> 'title', e ->> 'clients', e ->> 'status',
         (e ->> 'exec_joined_at')::timestamptz, coalesce((e ->> 'late')::boolean, false), (e ->> 'late_min')::int,
         coalesce((e ->> 'together_min')::int, 0), e -> 'details', now()
    from jsonb_array_elements(coalesce(p, '[]'::jsonb)) e
  on conflict (audit_key) do update set
    start_at = excluded.start_at, end_at = excluded.end_at, title = excluded.title, clients = excluded.clients,
    status = excluded.status, exec_joined_at = excluded.exec_joined_at, late = excluded.late, late_min = excluded.late_min,
    together_min = excluded.together_min, details = excluded.details, conference_id = excluded.conference_id, computed_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.meet_log(p_kind text, p_result jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_kind = 'sync' then
    update public.meet_settings set last_sync_at = now(), last_sync_result = p_result where id = 1;
  else
    update public.meet_settings set last_report_at = now(), last_report_result = p_result where id = 1;
  end if;
end $$;

-- Reuniões consolidadas de um período (relatório).
create or replace function public.meet_week(p_from timestamptz, p_to timestamptz)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'executive_id', a.executive_id, 'executive', x.name, 'email', x.email, 'start_at', a.start_at, 'end_at', a.end_at,
           'title', a.title, 'clients', a.clients, 'status', a.status, 'exec_joined_at', a.exec_joined_at, 'late', a.late,
           'late_min', a.late_min, 'together_min', a.together_min) order by x.name, a.start_at), '[]'::jsonb)
    from public.meet_audit a join public.meet_executives x on x.id = a.executive_id
   where a.start_at >= p_from and a.start_at < p_to
$$;

-- ---------------- Funções do painel (admin) ----------------

create or replace function public.meet_admin_get()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'settings', (select to_jsonb(s) from public.meet_settings s where id = 1),
    'executives', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'email', x.email, 'active', x.active,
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
    insert into public.meet_executives (name, email, active)
    values (trim(p ->> 'name'), v_email, coalesce((p ->> 'active')::boolean, true)) returning id into v_id;
  else
    update public.meet_executives set name = trim(p ->> 'name'), email = v_email,
           active = coalesce((p ->> 'active')::boolean, true) where id = v_id;
  end if;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.meet_admin_delete_executive(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public.meet_executives where id = p_id;
end $$;
