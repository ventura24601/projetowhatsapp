-- Reuniões: a página mostra reunião feita em outro link do Meet e, nas faltas, quando o executivo estava em outra sala.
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

select pg_temp.patch_fn('meet_dash', $x$'reason', details ->> 'reason')$x$,
                                     $x$'reason', details ->> 'reason', 'elsewhere', details -> 'elsewhere', 'alt_link', details -> 'alt_link')$x$);
