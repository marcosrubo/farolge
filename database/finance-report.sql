begin;

create index if not exists movimentos_financas_dia
  on public."MovimentosFinancas" (grupo, data_movimento desc, fonte desc, chave desc);

create or replace function public.farol_relatorio_financas(
  p_email text, p_month date default null, p_origin text default null,
  p_group uuid default null, p_after_day date default null,
  p_after_source text default null, p_after_key text default null
)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_group uuid;
  v_month date := p_month;
  v_months text[];
  v_rows jsonb;
begin
  select grupo into v_group from public."GruposAgendaPessoal" where email = p_email;
  if v_group is null or (p_group is not null and p_group <> v_group) then
    return jsonb_build_object('error', 'finance_group_changed');
  end if;

  if p_after_day is null then
    select array_agg(mes order by mes desc) into v_months
    from (
      select distinct to_char(data_movimento::timestamp, 'YYYY-MM') as mes
      from public."MovimentosFinancas" where grupo = v_group
    ) meses;
    v_month := coalesce(v_month, (v_months[1] || '-01')::date);
  end if;

  select coalesce(jsonb_agg(to_jsonb(m) order by m.dia desc, m.fonte desc, m.chave desc), '[]'::jsonb)
  into v_rows
  from (
    select m.data_movimento as dia, m.fonte, m.chave, m.natureza, m.cartao_pago, m.conteudo,
      e.tipo as origem, case when e.tipo <> 'cc' then to_char(e.competencia::timestamp, 'YYYY-MM') end as fatura,
      e.total <> e.processados as parcial
    from public."MovimentosFinancas" m
    join public."ExtratosFinancas" e using (grupo, fonte, competencia)
    where m.grupo = v_group
      and m.data_movimento >= v_month and m.data_movimento < v_month + interval '1 month'
      and (p_origin is null or e.tipo = p_origin)
      and (p_after_day is null or (m.data_movimento, m.fonte, m.chave) < (p_after_day, p_after_source, p_after_key))
    order by m.data_movimento desc, m.fonte desc, m.chave desc
    limit 101
  ) m;

  return jsonb_build_object('group', v_group, 'month', to_char(v_month::timestamp, 'YYYY-MM'),
    'months', to_jsonb(v_months), 'rows', v_rows);
end;
$$;

revoke all on function public.farol_relatorio_financas(text, date, text, uuid, date, text, text)
  from public, anon, authenticated;
grant execute on function public.farol_relatorio_financas(text, date, text, uuid, date, text, text)
  to service_role;

commit;
