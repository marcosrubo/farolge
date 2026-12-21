-- FAROL GE | Executar após schedule.sql. Não executar novamente a versão anterior da função.
begin;
alter table public.he_professores add column if not exists teste_disciplina int unique
 references public.he_disciplinas(id);

create table if not exists public.he_disponibilidades (
 cenario int not null,
 turno int not null,
 professor int not null references public.he_professores(id) on delete cascade,
 dia smallint not null check(dia between 1 and 5),
 aula int not null,
 estado text not null default 'D' check(estado in ('D','X','H')),
 primary key(cenario,professor,dia,aula),
 foreign key(cenario,turno) references public.he_cenarios(id,turno) on delete cascade,
 foreign key(turno,aula) references public.he_horarios(turno,aula) on update cascade on delete cascade
);
alter table public.he_disponibilidades enable row level security;
revoke all on public.he_disponibilidades from public,anon,authenticated;
grant select,insert,update,delete on public.he_disponibilidades to service_role;

-- O primeiro vínculo inicializa a semana. Outros vínculos preservam as marcações.
create or replace function public.he_iniciar_semana() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 insert into public.he_disponibilidades(cenario,turno,professor,dia,aula)
 select new.cenario,new.turno,new.professor,d,h.aula
 from public.he_horarios h cross join generate_series(1,5) d
 where h.turno=new.turno on conflict do nothing;
 return new;
end $$;
revoke all on function public.he_iniciar_semana() from public,anon,authenticated;
grant execute on function public.he_iniciar_semana() to service_role;
drop trigger if exists he_semana on public.he_vinculos;
create trigger he_semana after insert or update of professor,cenario,turno on public.he_vinculos
 for each row when (new.professor is not null) execute function public.he_iniciar_semana();

insert into public.he_disponibilidades(cenario,turno,professor,dia,aula)
select v.cenario,v.turno,v.professor,d,h.aula
from (select distinct cenario,turno,professor from public.he_vinculos where professor is not null) v
join public.he_horarios h on h.turno=v.turno cross join generate_series(1,5) d
on conflict do nothing;

-- Uma alteração por transação. Impedir sobrescrita a partir de uma tela antiga.
create or replace function public.he_cadastro(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 op text:=p->>'op'; k int:=(p->>'id')::int; n text:=p->>'nome';
 s int:=(p->>'turno')::int; origem int:=(p->>'origem')::int;
 c int:=(p->>'cenario')::int;
begin
 if op <> 'listar' then
  update he_parametros set versao=versao+1 where id=1 and versao=(p->>'versao')::int;
  if not found then return '{"error":"conflict"}'; end if;
  case op
   when 'professores' then
    if k is null then insert into he_professores(dados) values(p->>'dados');
    else update he_professores set dados=p->>'dados' where id=k and teste_disciplina is null; end if;
   when 'disciplinas' then
    if k is null then insert into he_disciplinas(nome,abreviado) values(n,p->>'abreviado');
    else update he_disciplinas set nome=n,abreviado=p->>'abreviado' where id=k; end if;
   when 'turmas' then
    if k is null then insert into he_turmas(nome,turno) values(n,s);
    else update he_turmas set nome=n,turno=s where id=k; end if;
   when 'grades' then
    if k is null then insert into he_grades(turma,disciplina,aulas) values((p->>'turma')::int,(p->>'disciplina')::int,(p->>'aulas')::int);
    else update he_grades set aulas=(p->>'aulas')::int where id=k; end if;
   when 'cenarios' then
    if k is not null then
     update he_cenarios set nome=n,inicio=(p->>'inicio')::date where id=k returning id into c;
    else
     if origem is not null then select turno into strict s from he_cenarios where id=origem; end if;
     insert into he_cenarios(nome,turno,inicio) values(n,s,(p->>'inicio')::date) returning id into c;
     if origem is null then
      insert into he_vinculos(cenario,turno,turma,disciplina,aulas)
       select c,s,g.turma,g.disciplina,g.aulas from he_grades g join he_turmas t on t.id=g.turma where t.turno=s;
     else
      insert into he_vinculos(cenario,turno,turma,disciplina,aulas,professor)
       select c,s,turma,disciplina,aulas,professor from he_vinculos where cenario=origem;
      -- O gatilho criou a semana padrão. Copiar inclusive a disponibilidade de quem saiu temporariamente.
      insert into he_disponibilidades(cenario,turno,professor,dia,aula,estado)
       select c,turno,professor,dia,aula,estado from he_disponibilidades where cenario=origem
       on conflict(cenario,professor,dia,aula) do update set estado=excluded.estado;
     end if;
     -- Permitir cenário ainda sem grade.
     perform 1;
    end if;
   when 'sincronizar' then
    select turno into strict s from he_cenarios where id=c;
    delete from he_vinculos v where v.cenario=c and not exists
     (select from he_grades g where g.turma=v.turma and g.disciplina=v.disciplina);
    insert into he_vinculos(cenario,turno,turma,disciplina,aulas)
     select c,s,g.turma,g.disciplina,g.aulas from he_grades g join he_turmas t on t.id=g.turma where t.turno=s
     on conflict(cenario,turma,disciplina) do update set aulas=excluded.aulas;
    perform 1;
   when 'disponibilidade' then
    select turno into strict s from he_cenarios where id=c;
    if not exists(select from he_vinculos where cenario=c and professor=(p->>'professor')::int)
       or jsonb_array_length(p->'semana')<>5*(select count(*) from he_horarios where turno=s)
    then raise no_data_found; end if;
    insert into he_disponibilidades(cenario,turno,professor,dia,aula,estado)
     select c,s,(p->>'professor')::int,x.dia,x.aula,x.estado
     from jsonb_to_recordset(p->'semana') as x(dia int,aula int,estado text)
     on conflict(cenario,professor,dia,aula) do update set estado=excluded.estado;
   when 'vincular' then update he_vinculos set professor=(p->>'professor')::int where id=k and cenario=c;
   when 'parametros' then update he_parametros set maximo=(p->>'maximo')::int where id=1;
   when 'excluir' then
    case p->>'tabela'
     when 'professores' then delete from he_professores where id=k;
     when 'disciplinas' then delete from he_disciplinas where id=k;
     when 'turmas' then delete from he_turmas where id=k;
     when 'grades' then delete from he_grades where id=k;
     when 'cenarios' then delete from he_cenarios where id=k;
    end case;
  end case;
  if not found then raise no_data_found; end if;
 end if;
 return jsonb_build_object('cenario',c,'parametros',(select to_jsonb(a) from he_parametros a where id=1),
  'turnos',(select coalesce(jsonb_agg(a order by id),'[]') from he_turnos a),
  'horarios',(select coalesce(jsonb_agg(a order by turno,aula),'[]') from he_horarios a),
  'turmas',(select coalesce(jsonb_agg(a order by id),'[]') from he_turmas a),
  'professores',(select coalesce(jsonb_agg(a order by id),'[]') from he_professores a),
  'disciplinas',(select coalesce(jsonb_agg(a order by nome),'[]') from he_disciplinas a),
  'grades',(select coalesce(jsonb_agg(a order by id),'[]') from he_grades a),
  'cenarios',(select coalesce(jsonb_agg(a order by inicio desc,id desc),'[]') from he_cenarios a),
  -- Só trafegam as exceções ao padrão D.
  'disponibilidades',(select coalesce(jsonb_agg(jsonb_build_object(
    'cenario',cenario,'professor',professor,'dia',dia,'aula',aula,'estado',estado)),'[]')
    from he_disponibilidades where estado<>'D'),
  'vinculos',(select coalesce(jsonb_agg(a order by id),'[]') from he_vinculos a));
exception
 when unique_violation then return '{"error":"duplicado"}';
 when foreign_key_violation then return '{"error":"referencia"}';
 when no_data_found then return '{"error":"conflict"}';
 when data_exception or integrity_constraint_violation or case_not_found then return '{"error":"invalido"}';
end $$;
revoke all on function public.he_cadastro(jsonb) from public,anon,authenticated;
grant execute on function public.he_cadastro(jsonb) to service_role;
notify pgrst,'reload schema';
commit;
