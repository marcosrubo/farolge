-- FAROL GE | Após as disponibilidades e a carga inicial de professores fictícios.
-- Executar o arquivo inteiro no Supabase. A atribuição é restrita aos dois cenários abaixo.
-- Uma única atribuição por cenário, turma e disciplina. Não altera a grade nem a quantidade de aulas.
do $$
declare
 m int; t int; r record; d int; p1 int; p2 int; soma int;
begin
 perform 1 from public.he_parametros where id=1 for update;
 if not found then raise exception 'Parâmetros ausentes.'; end if;
 select c.id into strict m from public.he_cenarios c join public.he_turnos s on s.id=c.turno
 where c.nome='Teste 1 M' and c.inicio=date '2027-01-01' and s.nome='Manhã';
 select c.id into strict t from public.he_cenarios c join public.he_turnos s on s.id=c.turno
 where c.nome='Teste 1 T' and c.inicio=date '2027-01-01' and s.nome='Tarde';

alter table public.he_professores add column if not exists numero_marcador smallint
 not null default 1 check(numero_marcador in (1,2));
alter table public.he_professores drop constraint if exists he_professores_teste_disciplina_key;
create unique index if not exists he_marcador_unico on public.he_professores(teste_disciplina,numero_marcador);


 -- Escolher turmas inteiras, deixando o maior total possível até 30 com o titular fictício inicial.
 for r in select * from (values
  (m,'MAT','MAT',39,30,array['9B','3B']),
  (t,'MAT','MAT',41,29,array['6B','6C','6D']),
  (m,'LPOR','LPORT',34,30,array['3B']),
  (t,'LPOR','LPORT',33,30,array['7C']),
  (m,'LESP','LESP',36,28,array['2B','3B']),
  (t,'LESP','LESP',36,28,array['8B','8C'])
 ) as plano(cenario,sigla,rotulo,esperado,principal,turmas) loop
  select id into strict d from public.he_disciplinas
   where upper(abreviado)=r.sigla or (r.sigla='LPOR' and upper(abreviado)='LPORT');
  select id into strict p1 from public.he_professores where teste_disciplina=d and numero_marcador=1;
  update public.he_professores set dados='x_'||r.rotulo where id=p1 and dados is distinct from 'x_'||r.rotulo;
  if not exists(select from public.he_professores where teste_disciplina=d and numero_marcador=2) then
   insert into public.he_professores(dados,teste_disciplina,numero_marcador) values('x_'||r.rotulo||'2',d,2);
  end if;
  select id into strict p2 from public.he_professores where teste_disciplina=d and numero_marcador=2;
  if exists(select from public.he_vinculos where cenario=r.cenario and disciplina=d
            and (professor is null or professor not in (p1,p2))) then
   raise exception 'Há aulas sem vínculo ou de outro professor em % no cenário %. Nada foi alterado.',r.sigla,r.cenario;
  end if;
  select sum(aulas) into soma from public.he_vinculos where cenario=r.cenario and disciplina=d;
  if soma is distinct from r.esperado then
   raise exception 'Carga inesperada para % no cenário %. Esperado %, encontrado %.',r.sigla,r.cenario,r.esperado,soma;
  end if;

  if exists(select from public.he_vinculos v join public.he_turmas u on u.id=v.turma
    where v.cenario=r.cenario and v.disciplina=d and v.professor=p2 and not (u.nome=any(r.turmas)))
  then raise exception 'O segundo marcador de % já está em outra turma. Confira o cenário %.',r.sigla,r.cenario; end if;

  update public.he_vinculos v set professor=p2 from public.he_turmas u
  where v.turma=u.id and u.nome=any(r.turmas) and v.cenario=r.cenario
    and v.disciplina=d and v.professor=p1;

  if (select count(*) from public.he_vinculos where cenario=r.cenario and disciplina=d and professor=p2)<>cardinality(r.turmas)
   or (select sum(aulas) from public.he_vinculos where cenario=r.cenario and disciplina=d and professor=p1) is distinct from r.principal
   or (select sum(aulas) from public.he_vinculos where cenario=r.cenario and disciplina=d and professor=p2) is distinct from (r.esperado-r.principal)
  then raise exception 'Confira as turmas e as cargas de % no cenário %. Nada foi alterado.',r.sigla,r.cenario; end if;
 end loop;
 update public.he_parametros set versao=versao+1 where id=1;
exception when no_data_found or too_many_rows then
 raise exception 'Confira se há um único cenário por nome, data e turno e se MAT, LPOR (ou LPORT) e LESP já têm seus professores fictícios originais.';
end $$;

-- Conferência dos dois turnos. São esperadas seis linhas.
select p.dados as professor,
 sum(v.aulas) filter(where c.nome='Teste 1 M') as manha,
 sum(v.aulas) filter(where c.nome='Teste 1 T') as tarde
from public.he_vinculos v join public.he_professores p on p.id=v.professor
join public.he_cenarios c on c.id=v.cenario join public.he_turnos s on s.id=c.turno
where c.inicio=date '2027-01-01' and (c.nome,s.nome) in (('Teste 1 M','Manhã'),('Teste 1 T','Tarde'))
 and p.teste_disciplina is not null and p.dados in ('x_MAT','x_LPORT','x_LESP','x_MAT2','x_LPORT2','x_LESP2')
group by p.dados order by p.dados;
