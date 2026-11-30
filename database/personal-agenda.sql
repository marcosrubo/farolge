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
  "Hora" time(0) not null,
  "Descrição" text not null,
  "Status" text not null check ("Status" in ('Atrasado', 'Agendado', 'Realizado', 'Arquivado')),
  revisao integer not null default 1
);

create index if not exists agenda_compromissos_grupo_data
  on public."CompromissosAgendaPessoal" ("Grupo", "Data", "Hora", id);

alter table public."GruposAgendaPessoal" enable row level security;
alter table public."CompromissosAgendaPessoal" enable row level security;
revoke all on public."GruposAgendaPessoal", public."CompromissosAgendaPessoal" from public, anon, authenticated;
grant select, insert, update on public."GruposAgendaPessoal", public."CompromissosAgendaPessoal" to service_role;

create or replace function public.farol_personal_agenda(
  p_email text, p_operation text, p_member text default null,
  p_filter text default 'Todos', p_offset integer default 0,
  p_id uuid default null, p_date date default null, p_time time default null,
  p_description text default null, p_status text default null, p_revision integer default null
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

  if p_operation in ('members', 'add-member') then
    return jsonb_build_object('members', (
      select jsonb_agg(email order by email) from public."GruposAgendaPessoal" where grupo = v_group
    ));
  end if;

  if p_operation = 'update-status' then
    update public."CompromissosAgendaPessoal"
      set "Status" = p_status, revisao = revisao + 1
      where id = p_id and "Grupo" = v_group and revisao = p_revision
        and p_status in ('Realizado', 'Arquivado');
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    return jsonb_build_object('saved', true);
  end if;

  v_now := date_trunc('minute', clock_timestamp() at time zone 'America/Sao_Paulo');

  if p_operation in ('create', 'edit') then
    v_status := case
      when p_operation = 'edit' and p_status in ('Realizado', 'Arquivado') then p_status
      when p_date + p_time < v_now then 'Atrasado'
      else 'Agendado'
    end;
    if p_operation = 'create' then
      insert into public."CompromissosAgendaPessoal" (id, "Grupo", "Data", "Hora", "Descrição", "Status")
        values (p_id, v_group, p_date, p_time, p_description, v_status)
        on conflict (id) do nothing;
      if not exists (select 1 from public."CompromissosAgendaPessoal" where id = p_id and "Grupo" = v_group) then
        return jsonb_build_object('error', 'agenda_conflict');
      end if;
    else
      update public."CompromissosAgendaPessoal"
        set "Data" = p_date, "Hora" = p_time, "Descrição" = p_description, "Status" = v_status,
          revisao = revisao + 1
        where id = p_id and "Grupo" = v_group and revisao = p_revision;
      if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    end if;
    return jsonb_build_object('saved', true);
  end if;

  if p_operation = 'list' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'date', data, 'time', to_char(hora, 'HH24:MI'),
      'description', descricao, 'status', status, 'revision', revisao) order by data, hora, id), '[]'::jsonb)
      into v_entries
    from (
      select * from (
        select id, "Data" as data, "Hora" as hora, "Descrição" as descricao, revisao,
          case when "Status" in ('Realizado', 'Arquivado') then "Status"
            when "Data" + "Hora" < v_now then 'Atrasado' else 'Agendado' end as status
        from public."CompromissosAgendaPessoal" where "Grupo" = v_group
      ) compromissos
      where p_filter = 'Todos' or status = p_filter
        or (p_filter = 'Atrasado/Agendado' and status in ('Atrasado', 'Agendado'))
      order by data, hora, id limit 51 offset p_offset
    ) pagina;
    return jsonb_build_object('hasMore', jsonb_array_length(v_entries) = 51, 'entries', v_entries - 50);
  end if;

  return jsonb_build_object('error', 'invalid_agenda');
end;
$$;

revoke all on function public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer)
  to service_role;

commit;
