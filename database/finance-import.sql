begin;

create table if not exists public."ExtratosFinancas" (
  grupo uuid not null,
  fonte text not null,
  competencia date not null,
  tipo text not null check (tipo in ('cc','ELO','VISA')),
  arquivo text not null,
  assinatura text not null,
  valor_fatura_chave text,
  total integer not null check (total between 0 and 2500),
  processados integer not null default 0 check (processados between 0 and total),
  primary key (grupo, fonte, competencia)
);

create table if not exists public."MovimentosFinancas" (
  grupo uuid not null,
  fonte text not null,
  chave text not null,
  competencia date not null,
  data_movimento date not null,
  natureza text not null check (natureza in ('movimento','pagamento_cc','pagamento_cartao')),
  cartao_pago text check (cartao_pago in ('ELO','VISA')),
  valor_debito_chave text,
  conteudo text not null,
  primary key (grupo, fonte, chave),
  foreign key (grupo, fonte, competencia) references public."ExtratosFinancas" (grupo, fonte, competencia)
);

create index if not exists movimentos_financas_conciliacao
  on public."MovimentosFinancas" (grupo, cartao_pago, competencia, valor_debito_chave)
  where natureza = 'pagamento_cc';

alter table public."ExtratosFinancas" enable row level security;
alter table public."MovimentosFinancas" enable row level security;
revoke all on public."ExtratosFinancas", public."MovimentosFinancas" from public, anon, authenticated, service_role;
grant select, insert, update on public."ExtratosFinancas" to service_role;
grant select, insert on public."MovimentosFinancas" to service_role;

create or replace function public.farol_proteger_grupo_extratos()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.grupo is distinct from new.grupo and exists (
    select 1 from public."ExtratosFinancas" where grupo = old.grupo
  ) then
    raise exception using errcode = 'P0001', message = 'agenda_member_group';
  end if;
  return new;
end;
$$;
revoke all on function public.farol_proteger_grupo_extratos() from public, anon, authenticated;
grant execute on function public.farol_proteger_grupo_extratos() to service_role;
drop trigger if exists proteger_grupo_extratos on public."GruposAgendaPessoal";
create trigger proteger_grupo_extratos before update of grupo on public."GruposAgendaPessoal"
for each row execute function public.farol_proteger_grupo_extratos();

-- Confirma a data pelo débito identificado no extrato de c/c completo.
-- Um débito ou uma fatura ambíguos ficam pendentes de conferência.
create or replace view public."FaturasExtratosFinancas" with (security_invoker = true) as
select f.grupo, f.fonte, f.arquivo, f.tipo, f.competencia, f.competencia + 9 as vencimento_previsto,
  case when f.total = f.processados and p.quantidade = 1 and not exists (
    select 1 from public."ExtratosFinancas" outra
    where outra.grupo = f.grupo and outra.tipo = f.tipo and outra.competencia = f.competencia
      and outra.valor_fatura_chave = f.valor_fatura_chave and outra.fonte <> f.fonte
  ) then p.data end as data_debito,
  f.total = f.processados as completa
from public."ExtratosFinancas" f
left join lateral (
  select count(*) as quantidade, min(m.data_movimento) as data
  from public."MovimentosFinancas" m
  join public."ExtratosFinancas" cc using (grupo, fonte, competencia)
  where m.grupo = f.grupo and m.competencia = f.competencia and cc.tipo = 'cc'
    and cc.total = cc.processados and m.natureza = 'pagamento_cc' and m.cartao_pago = f.tipo
    and m.valor_debito_chave = f.valor_fatura_chave
) p on true
where f.tipo in ('ELO','VISA');

revoke all on public."FaturasExtratosFinancas" from public, anon, authenticated, service_role;
grant select on public."FaturasExtratosFinancas" to service_role;

create or replace function public.farol_carga_extratos(
  p_email text, p_group uuid default null, p_statement jsonb default null,
  p_offset integer default 0, p_rows jsonb default null, p_status boolean default false
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_group uuid;
  v_source text := p_statement->>'source';
  v_period date := (p_statement->>'period')::date;
  v_batch integer;
  v_existing public."ExtratosFinancas"%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('farol.agenda:' || p_email, 0));
  select grupo into v_group from public."GruposAgendaPessoal" where email = p_email;
  if v_group is null or (p_group is not null and v_group <> p_group) then
    return jsonb_build_object('error', 'finance_group_changed');
  end if;
  if p_status then
    return jsonb_build_object('faturas', coalesce((
      select jsonb_agg(to_jsonb(f) - 'grupo' - 'fonte' order by f.competencia desc, f.arquivo)
      from public."FaturasExtratosFinancas" f where f.grupo = v_group
    ), '[]'::jsonb));
  end if;
  if p_statement is null then return jsonb_build_object('group', v_group); end if;
  if p_group is null or p_rows is null or p_offset is null or p_offset < 0 then
    return jsonb_build_object('error', 'finance_invalid_batch');
  end if;

  -- Participantes do mesmo grupo podem retomar o mesmo arquivo sem duplicar linhas.
  perform pg_advisory_xact_lock(hashtextextended('farol.financas:' || v_group::text, 0));
  v_batch := jsonb_array_length(p_rows);
  select * into v_existing from public."ExtratosFinancas"
  where grupo = v_group and fonte = v_source and competencia = v_period;

  if v_existing.assinatura is not null and v_existing.assinatura <> p_statement->>'signature' then
    return jsonb_build_object('error', 'finance_statement_conflict');
  end if;
  if p_offset + v_batch <= v_existing.processados then
    return jsonb_build_object('replayed', true);
  end if;
  if p_offset <> coalesce(v_existing.processados, 0)
    or p_offset + v_batch > (p_statement->>'total')::int then
    return jsonb_build_object('error', 'finance_invalid_batch');
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) r
    join public."MovimentosFinancas" m on m.grupo = v_group and m.fonte = v_source and m.chave = r->>'id'
    where m.competencia <> v_period
  ) then
    return jsonb_build_object('error', 'finance_transaction_conflict');
  end if;

  insert into public."ExtratosFinancas" (grupo, fonte, competencia, tipo, arquivo, assinatura, valor_fatura_chave, total)
  values (v_group, v_source, v_period, p_statement->>'type', p_statement->>'name', p_statement->>'signature',
    p_statement->>'billKey', (p_statement->>'total')::int)
  on conflict (grupo, fonte, competencia) do nothing;

  insert into public."MovimentosFinancas" (grupo, fonte, chave, competencia, data_movimento, natureza,
    cartao_pago, valor_debito_chave, conteudo)
  select v_group, v_source, r->>'id', v_period, (r->>'day')::date, r->>'kind', r->>'cardPayment',
    r->>'debitKey', r->>'payload'
  from jsonb_array_elements(p_rows) r;

  update public."ExtratosFinancas" set processados = p_offset + v_batch
  where grupo = v_group and fonte = v_source and competencia = v_period;
  return jsonb_build_object('replayed', false);
end;
$$;

revoke all on function public.farol_carga_extratos(text, uuid, jsonb, integer, jsonb, boolean)
  from public, anon, authenticated;
grant execute on function public.farol_carga_extratos(text, uuid, jsonb, integer, jsonb, boolean) to service_role;

commit;
