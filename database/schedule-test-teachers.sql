-- FAROL GE | Somente Teste 1 M e Teste 1 T de 01/01/2027.
-- Rodar depois de schedule-availability.sql e das grades. Pode ser repetido.
do $$
declare
 m int; t int; n int; alterados int:=0;
begin
 perform 1 from public.he_parametros where id=1 for update;
 if not found then raise exception 'Parâmetros do horário ausentes.'; end if;
 select c.id into strict m from public.he_cenarios c join public.he_turnos s on s.id=c.turno
 where c.nome='Teste 1 M' and c.inicio=date '2027-01-01' and s.nome='Manhã';
 select c.id into strict t from public.he_cenarios c join public.he_turnos s on s.id=c.turno
 where c.nome='Teste 1 T' and c.inicio=date '2027-01-01' and s.nome='Tarde';

 if exists(select from public.he_vinculos v join public.he_professores p on p.id=v.professor
   where v.cenario in (m,t) and p.teste_disciplina is distinct from v.disciplina)
 then raise exception 'Já há outro professor vinculado em um dos cenários de teste. Confira os vínculos antes de prosseguir.'; end if;

 -- Completar pares ausentes se os cenários foram criados antes da importação das grades.
 insert into public.he_vinculos(cenario,turno,turma,disciplina,aulas)
 select c.id,c.turno,g.turma,g.disciplina,g.aulas from public.he_cenarios c
 join public.he_turmas u on u.turno=c.turno join public.he_grades g on g.turma=u.id
 where c.id in (m,t) on conflict(cenario,turma,disciplina) do nothing;
 get diagnostics n=row_count;
 alterados:=alterados+n;
 if exists(select from public.he_cenarios c where c.id in (m,t)
   and not exists(select from public.he_vinculos v where v.cenario=c.id))
 then raise exception 'Uma das grades está vazia. Confira a carga das disciplinas e das turmas.'; end if;

 -- Somente identificadores sintéticos. Os cadastros reais continuam cifrados.
 insert into public.he_professores as p(dados,teste_disciplina)
 select 'x_'||d.abreviado,d.id from public.he_disciplinas d
 where true on conflict(teste_disciplina) do update set dados=excluded.dados
 where p.dados is distinct from excluded.dados;
 get diagnostics n=row_count;
 alterados:=alterados+n;
 update public.he_vinculos v set professor=p.id from public.he_professores p
 where v.cenario in (m,t) and v.professor is null and p.teste_disciplina=v.disciplina;
 get diagnostics n=row_count;
 if alterados+n>0 then update public.he_parametros set versao=versao+1 where id=1; end if;
exception
 when no_data_found or too_many_rows then
  raise exception 'É necessário exatamente um Teste 1 M de manhã e um Teste 1 T à tarde, ambos em 01/01/2027.';
end $$;

select c.nome as cenario,count(distinct v.professor) as professores,
 count(v.professor) as atribuicoes,sum(v.aulas) as aulas_semanais,
 (select count(*) from public.he_disponibilidades a where a.cenario=c.id
   and exists(select from public.he_vinculos b where b.cenario=c.id and b.professor=a.professor)) as horarios
from public.he_cenarios c join public.he_turnos s on s.id=c.turno
join public.he_vinculos v on v.cenario=c.id
where c.inicio=date '2027-01-01' and (c.nome,s.nome) in (('Teste 1 M','Manhã'),('Teste 1 T','Tarde'))
group by c.id order by c.nome;
