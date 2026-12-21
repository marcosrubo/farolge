-- FAROL GE | Após schedule-availability.sql. Um registro imutável por processamento concluído.
begin;
create table if not exists public.he_horarios_gerados(
 id integer generated always as identity primary key,
 cenario integer not null references public.he_cenarios(id) on delete cascade,
 criado_em timestamptz not null default clock_timestamp(),
 versao integer not null,
 titulo text not null,
 grade text not null
);
create index if not exists he_historico_cenario on public.he_horarios_gerados(cenario,id desc);
alter table public.he_horarios_gerados enable row level security;
revoke all on public.he_horarios_gerados from public, anon, authenticated;
grant select,insert on public.he_horarios_gerados to service_role;

create or replace function public.he_historico(p jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 c int:=(p->>'cenario')::int;
 k int:=(p->>'id')::int;
 registro jsonb;
begin
 if p->>'op'='gerar' then
  perform 1 from public.he_parametros where id=1 and versao=(p->>'versao')::int for share;
  if not found then return '{"error":"conflict"}'; end if;
  insert into public.he_horarios_gerados(cenario,versao,titulo,grade)
    values(c,(p->>'versao')::int,p->>'titulo',p->>'grade') returning id into k;
 elsif p->>'op'='abrir' then
  select to_jsonb(h) into registro from public.he_horarios_gerados h where h.cenario=c and h.id=k;
  if not found then return '{"error":"conflict"}'; end if;
 elsif p->>'op'<>'historico' then
  return '{"error":"invalido"}';
 end if;
 return jsonb_build_object('id',k,'registro',registro,'lista',
   (select coalesce(jsonb_agg(jsonb_build_object('id',id,'titulo',titulo) order by id desc),'[]')
    from public.he_horarios_gerados where cenario=c));
exception when foreign_key_violation then return '{"error":"conflict"}';
end $$;
revoke all on function public.he_historico(jsonb) from public,anon,authenticated;
grant execute on function public.he_historico(jsonb) to service_role;
notify pgrst,'reload schema';
commit;
