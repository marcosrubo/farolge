begin;

create table if not exists public."GruposAgendaPessoal" (
  grupo uuid not null,
  email text primary key,
  check (email ~ '^[a-z0-9_+-]+(\.[a-z0-9_+-]+)*@(escola\.pr\.gov\.br|gmail\.com)$')
);

create index if not exists agenda_membros_grupo on public."GruposAgendaPessoal" (grupo);

create table if not exists public."CompromissosAgendaPessoal" (
  id uuid primary key,
  "Grupo" uuid not null,
  "Data" date not null,
  "Hora" time(0),
  "Descrição" text not null,
  "Status" text not null check ("Status" in ('Atrasado', 'Agendado', 'Realizado', 'Arquivado')),
  revisao integer not null default 1
);

create index if not exists agenda_compromissos_grupo_data
  on public."CompromissosAgendaPessoal" ("Grupo", "Data", "Hora", id);

alter table public."CompromissosAgendaPessoal"
  add column if not exists recorrencia text,
  add column if not exists recorrencia_valor integer,
  add column if not exists responsavel_email text,
  add column if not exists compromisso_conjunto boolean not null default false,
  alter column "Data" drop not null,
  alter column "Hora" drop not null;

alter table public."CompromissosAgendaPessoal"
  drop constraint if exists agenda_responsavel_valido,
  add constraint agenda_responsavel_valido check (not compromisso_conjunto or responsavel_email is null),
  drop constraint if exists agenda_recorrencia_valida,
  add constraint agenda_recorrencia_valida check (
    (recorrencia is null and recorrencia_valor is null and "Data" is not null)
    or (recorrencia is not null and recorrencia_valor is not null and "Data" is null
      and "Status" in ('Agendado', 'Arquivado')
      and ((recorrencia = 'semanal' and recorrencia_valor between 1 and 7)
        or (recorrencia = 'mensal' and recorrencia_valor between 1 and 31)
        or (recorrencia = 'anual' and recorrencia_valor between 1 and 12)))
  );

alter table public."GruposAgendaPessoal" enable row level security;
alter table public."CompromissosAgendaPessoal" enable row level security;
revoke all on public."GruposAgendaPessoal", public."CompromissosAgendaPessoal" from public, anon, authenticated;
grant select, insert, update on public."GruposAgendaPessoal", public."CompromissosAgendaPessoal" to service_role;
grant delete on public."CompromissosAgendaPessoal" to service_role;

-- Remove a assinatura anterior para manter uma só função no PostgREST.
drop function if exists public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer);
drop function if exists public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer);

create or replace function public.farol_personal_agenda(
  p_email text, p_operation text, p_member text default null,
  p_filter text default 'Todos', p_offset integer default 0,
  p_id uuid default null, p_date date default null, p_time time default null,
  p_description text default null, p_status text default null, p_revision integer default null,
  p_recurrence text default null, p_recurrence_value integer default null, p_owner text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_group uuid;
  v_member_group uuid;
  v_now timestamp;
  v_status text;
  v_entries jsonb;
  v_members jsonb;
begin
  -- Serializa a inicialização, a inclusão e as gravações por e-mail.
  -- Para inclusão, a mesma ordem de chaves evita impasses entre dois convites.
  if p_operation = 'add-member' and p_member is distinct from p_email then
    perform pg_advisory_xact_lock(least(hashtextextended('farol.agenda:' || p_email, 0), hashtextextended('farol.agenda:' || p_member, 0)));
    perform pg_advisory_xact_lock(greatest(hashtextextended('farol.agenda:' || p_email, 0), hashtextextended('farol.agenda:' || p_member, 0)));
  else
    perform pg_advisory_xact_lock(hashtextextended('farol.agenda:' || p_email, 0));
  end if;

  select grupo into v_group from public."GruposAgendaPessoal" where email = p_email;
  if v_group is null then
    v_group := gen_random_uuid();
    insert into public."GruposAgendaPessoal" (grupo, email) values (v_group, p_email);
  end if;

  if p_operation = 'add-member' then
    select grupo into v_member_group from public."GruposAgendaPessoal" where email = p_member;
    if v_member_group is null then
      insert into public."GruposAgendaPessoal" (grupo, email) values (v_group, p_member);
    elsif v_member_group <> v_group then
      if (select count(*) from public."GruposAgendaPessoal" where grupo = v_member_group) > 1
        or exists (select 1 from public."CompromissosAgendaPessoal" where "Grupo" = v_member_group) then
        return jsonb_build_object('error', 'agenda_member_group');
      end if;
      update public."GruposAgendaPessoal" set grupo = v_group where email = p_member;
    end if;
  end if;

  if p_operation in ('list', 'members', 'add-member') then
    select jsonb_agg(email order by email) into v_members from public."GruposAgendaPessoal" where grupo = v_group;
    if p_operation <> 'list' then return jsonb_build_object('members', v_members); end if;
  end if;

  if p_operation in ('list', 'create', 'edit') and p_owner is not null and p_owner <> 'group'
    and not exists (select 1 from public."GruposAgendaPessoal" where grupo = v_group and email = p_owner) then
    return jsonb_build_object('error', 'agenda_owner_outside_group');
  end if;

  if p_operation = 'delete' then
    delete from public."CompromissosAgendaPessoal"
      where id = p_id and "Grupo" = v_group and revisao = p_revision and "Status" = 'Arquivado';
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    return jsonb_build_object('deleted', true);
  end if;

  if p_operation = 'update-status' then
    update public."CompromissosAgendaPessoal"
      set "Status" = p_status, revisao = revisao + 1
      where id = p_id and "Grupo" = v_group and revisao = p_revision
        and (p_status = 'Arquivado' or (p_status = 'Realizado' and recorrencia is null));
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    return jsonb_build_object('saved', true);
  end if;

  v_now := date_trunc('minute', clock_timestamp() at time zone 'America/Sao_Paulo');

  if p_operation in ('create', 'edit') then
    v_status := case
      when p_operation = 'edit' and p_status in ('Realizado', 'Arquivado') then p_status
      when p_recurrence is not null then 'Agendado'
      when p_date + coalesce(p_time, time '23:59') < v_now then 'Atrasado'
      else 'Agendado'
    end;
    if p_operation = 'create' then
      insert into public."CompromissosAgendaPessoal"
        (id, "Grupo", "Data", "Hora", "Descrição", "Status", recorrencia, recorrencia_valor, responsavel_email, compromisso_conjunto)
        values (p_id, v_group, p_date, p_time, p_description, v_status, p_recurrence, p_recurrence_value,
          nullif(coalesce(p_owner, p_email), 'group'), p_owner is not distinct from 'group')
        on conflict (id) do nothing;
      if not exists (select 1 from public."CompromissosAgendaPessoal" where id = p_id and "Grupo" = v_group) then
        return jsonb_build_object('error', 'agenda_conflict');
      end if;
    else
      update public."CompromissosAgendaPessoal"
        set "Data" = p_date, "Hora" = p_time, "Descrição" = p_description, "Status" = v_status,
          recorrencia = p_recurrence, recorrencia_valor = p_recurrence_value, revisao = revisao + 1,
          responsavel_email = case when p_owner is null then responsavel_email else nullif(p_owner, 'group') end,
          compromisso_conjunto = case when p_owner is null then compromisso_conjunto else p_owner = 'group' end
        where id = p_id and "Grupo" = v_group and revisao = p_revision
          and (recorrencia is null) = (p_recurrence is null)
          and (recorrencia is null or v_status <> 'Realizado');
      if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    end if;
    return jsonb_build_object('saved', true);
  end if;

  if p_operation = 'list' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'date', data, 'time', to_char(hora, 'HH24:MI'),
      'description', descricao, 'status', status, 'revision', revisao,
      'recurrence', recorrencia, 'recurrenceValue', recorrencia_valor,
      'owner', responsavel_email, 'joint', compromisso_conjunto)
      order by ordem_recorrencia, recorrencia_valor, data, hora, id), '[]'::jsonb)
      into v_entries
    from (
      select * from (
        select id, "Data" as data, "Hora" as hora, "Descrição" as descricao, revisao, recorrencia, recorrencia_valor,
          responsavel_email, compromisso_conjunto,
          case recorrencia when 'semanal' then 1 when 'mensal' then 2 when 'anual' then 3 else 0 end as ordem_recorrencia,
          case when "Status" in ('Realizado', 'Arquivado') then "Status"
            when recorrencia is not null then 'Recorrente'
            when "Data" + coalesce("Hora", time '23:59') < v_now then 'Atrasado' else 'Agendado' end as status
        from public."CompromissosAgendaPessoal"
        where "Grupo" = v_group and (p_owner is null or p_owner = 'group' or responsavel_email = p_owner)
      ) compromissos
      where p_filter = 'Todos' or status = p_filter
        or (p_filter = 'Atrasado/Agendado' and status in ('Atrasado', 'Agendado'))
      order by ordem_recorrencia, recorrencia_valor, data, hora, id limit 51 offset p_offset
    ) pagina;
    return jsonb_build_object('hasMore', jsonb_array_length(v_entries) = 51, 'entries', v_entries - 50, 'members', v_members);
  end if;

  return jsonb_build_object('error', 'invalid_agenda');
end;
$$;

revoke all on function public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer, text)
  to service_role;

commit;
