begin;

create table if not exists public."ContasFinancas" (
  grupo uuid not null,
  id uuid not null,
  conta_mae uuid,
  nome text not null,
  tipo text not null check (tipo in ('entrada', 'saida', 'totalizador')),
  ordem integer not null check (ordem > 0),
  revisao integer not null default 1,
  primary key (grupo, id),
  foreign key (grupo, conta_mae) references public."ContasFinancas" (grupo, id),
  check (conta_mae is not null or tipo = 'totalizador'),
  check (conta_mae is distinct from id)
);

create index if not exists contas_financas_irmas
  on public."ContasFinancas" (grupo, conta_mae, ordem, id);

alter table public."ContasFinancas" enable row level security;
revoke all on public."ContasFinancas" from public, anon, authenticated, service_role;
grant select, insert, update on public."ContasFinancas" to service_role;

-- A inclusão de membro pode transferir somente um cadastro individual sem registros.
create or replace function public.farol_proteger_grupo_financas()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.grupo is distinct from new.grupo and exists (
    select 1 from public."ContasFinancas" where grupo = old.grupo
  ) then
    raise exception using errcode = 'P0001', message = 'agenda_member_group';
  end if;
  return new;
end;
$$;

revoke all on function public.farol_proteger_grupo_financas() from public, anon, authenticated;
grant execute on function public.farol_proteger_grupo_financas() to service_role;
drop trigger if exists proteger_grupo_financas on public."GruposAgendaPessoal";
create trigger proteger_grupo_financas before update of grupo on public."GruposAgendaPessoal"
for each row execute function public.farol_proteger_grupo_financas();

create or replace function public.farol_contas_financas(
  p_email text, p_operation text, p_group uuid default null, p_id uuid default null,
  p_parent uuid default null, p_name text default null, p_type text default null,
  p_order integer default null, p_revision integer default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_group uuid;
  v_current public."ContasFinancas"%rowtype;
  v_accounts jsonb;
begin
  -- Usa a mesma chave do compartilhamento para estabilizar o vínculo do e-mail.
  perform pg_advisory_xact_lock(hashtextextended('farol.agenda:' || p_email, 0));
  select grupo into v_group from public."GruposAgendaPessoal" where email = p_email;
  if v_group is null then
    return jsonb_build_object('error', 'finance_group_changed');
  end if;

  if p_operation in ('finance-create', 'finance-edit') then
    if v_group is distinct from p_group then
      return jsonb_build_object('error', 'finance_group_changed');
    end if;

    -- A validação da árvore e a gravação são serializadas entre os membros.
    perform pg_advisory_xact_lock(hashtextextended('farol.financas:' || v_group::text, 0));
    select * into v_current from public."ContasFinancas" where grupo = v_group and id = p_id;

    if p_operation = 'finance-edit' and v_current.revisao is distinct from p_revision then
      return jsonb_build_object('error', 'finance_account_conflict');
    end if;

    -- O mesmo ID em um reenvio de criação recupera a conta já gravada.
    if p_operation = 'finance-edit' or v_current.id is null then
      if p_parent is null and p_type is distinct from 'totalizador' then
        return jsonb_build_object('error', 'finance_root_type');
      end if;

      if p_parent is not null then
        if not exists (
          select 1 from public."ContasFinancas"
          where grupo = v_group and id = p_parent and tipo = 'totalizador'
        ) then
          return jsonb_build_object('error', 'finance_invalid_parent');
        end if;

        if exists (
          with recursive ancestrais(id, conta_mae) as (
            select id, conta_mae from public."ContasFinancas" where grupo = v_group and id = p_parent
            union
            select c.id, c.conta_mae from public."ContasFinancas" c
            join ancestrais a on c.id = a.conta_mae where c.grupo = v_group
          )
          select 1 from ancestrais where id = p_id
        ) then
          return jsonb_build_object('error', 'finance_account_cycle');
        end if;
      end if;

      if p_type <> 'totalizador' and exists (
        select 1 from public."ContasFinancas" where grupo = v_group and conta_mae = p_id
      ) then
        return jsonb_build_object('error', 'finance_account_has_children');
      end if;

      if p_operation = 'finance-create' then
        insert into public."ContasFinancas" (grupo, id, conta_mae, nome, tipo, ordem)
        values (v_group, p_id, p_parent, p_name, p_type, p_order);
      else
        update public."ContasFinancas"
        set conta_mae = p_parent, nome = p_name, tipo = p_type, ordem = p_order, revisao = revisao + 1
        where grupo = v_group and id = p_id;
      end if;
    end if;
  elsif p_operation is distinct from 'finance-accounts' then
    return jsonb_build_object('error', 'invalid_finance_account');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'parentId', conta_mae, 'name', nome, 'type', tipo, 'order', ordem, 'revision', revisao
  ) order by ordem, id), '[]'::jsonb) into v_accounts
  from public."ContasFinancas" where grupo = v_group;

  return jsonb_build_object('group', v_group, 'accounts', v_accounts);
end;
$$;

revoke all on function public.farol_contas_financas(text, text, uuid, uuid, uuid, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.farol_contas_financas(text, text, uuid, uuid, uuid, text, text, integer, integer)
  to service_role;

commit;
