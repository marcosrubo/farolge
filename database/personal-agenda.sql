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
  add column if not exists autor_email text,
  add column if not exists edicao_compartilhada boolean not null default false,
  add column if not exists compromisso_conjunto boolean not null default false,
  add column if not exists lembrete boolean not null default false,
  add column if not exists recorrencia_inicio date,
  add column if not exists realizado_em timestamptz,
  alter column "Data" drop not null,
  alter column "Hora" drop not null;

update public."CompromissosAgendaPessoal"
  set autor_email = null where btrim(autor_email) = '';

alter table public."CompromissosAgendaPessoal"
  drop constraint if exists agenda_responsavel_valido,
  add constraint agenda_responsavel_valido check (not compromisso_conjunto or responsavel_email is null),
  drop constraint if exists agenda_inicio_recorrente_valido,
  add constraint agenda_inicio_recorrente_valido check (recorrencia_inicio is null
    or (recorrencia is not null and recorrencia_inicio between date '0001-01-01' and date '9999-12-31')),
  drop constraint if exists agenda_recorrencia_valida,
  add constraint agenda_recorrencia_valida check (
    (lembrete and recorrencia is null and recorrencia_valor is null and "Data" is null and "Hora" is null
      and "Status" in ('Agendado', 'Realizado', 'Arquivado'))
    or (not lembrete and recorrencia is null and recorrencia_valor is null and "Data" is not null)
    or (not lembrete and recorrencia is not null and recorrencia_valor is not null and "Data" is null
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

create table if not exists public."DatasRecorrentesAgendaPessoal" (
  compromisso uuid not null references public."CompromissosAgendaPessoal" (id) on delete cascade,
  data_prevista date not null,
  realizado boolean not null default false,
  primary key (compromisso, data_prevista)
);
alter table public."DatasRecorrentesAgendaPessoal"
  add column if not exists realizado_em timestamptz;
alter table public."DatasRecorrentesAgendaPessoal" enable row level security;
revoke all on public."DatasRecorrentesAgendaPessoal" from public, anon, authenticated;
grant select, insert, update, delete on public."DatasRecorrentesAgendaPessoal" to service_role;

-- O índice zero representa a semana, o mês ou o ano da data inicial.
create or replace function public.farol_agenda_indice(p_start date, p_frequency text, p_date date)
returns integer language sql immutable strict set search_path = '' as $$
  select case p_frequency
    when 'semanal' then (date_trunc('week', p_date::timestamp)::date - date_trunc('week', p_start::timestamp)::date) / 7
    when 'mensal' then extract(year from age(date_trunc('month', p_date::timestamp), date_trunc('month', p_start::timestamp)))::int * 12
      + extract(month from age(date_trunc('month', p_date::timestamp), date_trunc('month', p_start::timestamp)))::int
    when 'anual' then extract(year from p_date)::int - extract(year from p_start)::int
  end
$$;

create or replace function public.farol_agenda_data(p_start date, p_frequency text, p_value integer, p_index integer)
returns date language sql immutable strict set search_path = '' as $$
  with periodo as (
    select date_trunc('month', p_start::timestamp) + make_interval(months => p_index) as mes
  ), prevista as (
    select case p_frequency
      when 'semanal' then date_trunc('week', p_start::timestamp)::date + (p_index * 7 + p_value - 1)
      when 'mensal' then mes::date + least(p_value - 1, (mes + interval '1 month')::date - mes::date - 1)
      when 'anual' then make_date(extract(year from p_start)::int + p_index, p_value, 1)
    end as data
    from periodo
  )
  select data from prevista where data <= date '9999-12-31'
$$;

create or replace function public.farol_agenda_data_vigente(p_start date, p_frequency text, p_value integer, p_date date)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_date >= p_start and p_date = public.farol_agenda_data(
    p_start, p_frequency, p_value, public.farol_agenda_indice(p_start, p_frequency, p_date)
  ), false)
$$;

create or replace function public.farol_agenda_pendencia(
  p_id uuid, p_start date, p_frequency text, p_value integer, p_time time, p_now timestamp
)
returns table (primeiro integer, futuro integer, pendente date, proxima date)
language sql stable set search_path = '' as $$
  with limites as (
    select (public.farol_agenda_data(p_start, p_frequency, p_value, 0) < p_start)::int as primeiro,
      greatest(0, public.farol_agenda_indice(p_start, p_frequency, p_now::date)) as atual,
      (select count(*)::int from public."DatasRecorrentesAgendaPessoal" where compromisso = p_id and realizado) as baixas
    where p_start is not null
  ), indices as (
    select primeiro, greatest(primeiro, atual + case
      when public.farol_agenda_data(p_start, p_frequency, p_value, atual) + coalesce(p_time, time '23:59') < p_now then 1 else 0
    end) as futuro, baixas
    from limites
  )
  select indices.primeiro, indices.futuro, pendente.data, proxima.data
  from indices
  left join lateral (
    select data from generate_series(indices.primeiro, indices.primeiro + indices.baixas) i
    cross join lateral public.farol_agenda_data(p_start, p_frequency, p_value, i) data
    where data is not null and not exists (
      select from public."DatasRecorrentesAgendaPessoal" where compromisso = p_id and data_prevista = data and realizado
    )
    order by i limit 1
  ) pendente on true
  left join lateral (
    select data from generate_series(indices.futuro, indices.futuro + indices.baixas) i
    cross join lateral public.farol_agenda_data(p_start, p_frequency, p_value, i) data
    where data is not null and not exists (
      select from public."DatasRecorrentesAgendaPessoal" where compromisso = p_id and data_prevista = data and realizado
    )
    order by i limit 1
  ) proxima on true
$$;

revoke all on function public.farol_agenda_indice(date, text, date), public.farol_agenda_data(date, text, integer, integer),
  public.farol_agenda_data_vigente(date, text, integer, date),
  public.farol_agenda_pendencia(uuid, date, text, integer, time, timestamp) from public, anon, authenticated;
grant execute on function public.farol_agenda_indice(date, text, date), public.farol_agenda_data(date, text, integer, integer),
  public.farol_agenda_data_vigente(date, text, integer, date),
  public.farol_agenda_pendencia(uuid, date, text, integer, time, timestamp) to service_role;

-- Remove a assinatura anterior para manter uma só função no PostgREST.
drop function if exists public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer);
drop function if exists public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer);
drop function if exists public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer, text);
drop function if exists public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer, text, date, boolean);

create or replace function public.farol_personal_agenda(
  p_email text, p_operation text, p_member text default null,
  p_filter text default 'Todos', p_offset integer default 0,
  p_id uuid default null, p_date date default null, p_time time default null,
  p_description text default null, p_status text default null, p_revision integer default null,
  p_recurrence text default null, p_recurrence_value integer default null, p_owner text default null,
  p_recurrence_start date default null, p_done boolean default null,
  p_shared_editing boolean default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_group uuid;
  v_member_group uuid;
  v_observed_now timestamp;
  v_now timestamp;
  v_status text;
  v_entries jsonb;
  v_members jsonb;
  v_item public."CompromissosAgendaPessoal"%rowtype;
  v_summary record;
  v_index integer;
  v_last integer;
  v_old_count integer;
  v_skip integer;
  v_current_date boolean;
  v_start date;
  v_date date;
  v_from date;
  v_until date;
  v_realized_offset integer := 0;
  v_listing boolean := p_operation in ('list', 'list-with-reminders');
  v_combined boolean := p_filter = 'Atrasado/Agendado + Recorrente';
  v_reminder boolean := p_operation in ('create-reminder', 'edit-reminder');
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

  if v_listing or p_operation in ('members', 'add-member') then
    select jsonb_agg(email order by email) into v_members from public."GruposAgendaPessoal" where grupo = v_group;
    if not v_listing then return jsonb_build_object('members', v_members); end if;
  end if;

  if p_operation in ('delete', 'update-status', 'convert-reminder', 'edit', 'edit-reminder', 'recurrence-status') then
    select * into v_item from public."CompromissosAgendaPessoal"
      where id = p_id and "Grupo" = v_group for update;
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    if p_operation in ('delete', 'convert-reminder', 'edit', 'edit-reminder')
      and not v_item.edicao_compartilhada and v_item.autor_email is not null and v_item.autor_email <> p_email then
      return jsonb_build_object('error', 'agenda_not_owner');
    end if;
  end if;

  if (v_listing or v_reminder or p_operation in ('calendar', 'create', 'edit', 'convert-reminder')) and p_owner is not null and p_owner <> 'group'
    and not exists (select 1 from public."GruposAgendaPessoal" where grupo = v_group and email = p_owner) then
    return jsonb_build_object('error', 'agenda_owner_outside_group');
  end if;

  if p_operation = 'delete' then
    if v_item.autor_email is null then
      return jsonb_build_object('error', 'agenda_owner_required_for_delete');
    end if;
    delete from public."CompromissosAgendaPessoal"
      where id = p_id and "Grupo" = v_group and revisao = p_revision and "Status" = 'Arquivado';
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    return jsonb_build_object('deleted', true);
  end if;

  if p_operation = 'update-status' then
    v_status := case
      when p_status <> 'Pendente' then p_status
      when v_item.lembrete then 'Agendado'
      when v_item."Data" + coalesce(v_item."Hora", time '23:59') <
        date_trunc('minute', clock_timestamp() at time zone 'America/Sao_Paulo') then 'Atrasado'
      else 'Agendado'
    end;
    update public."CompromissosAgendaPessoal"
      set "Status" = v_status, revisao = revisao + 1,
        realizado_em = case when p_status = 'Pendente' then null
          when p_status = 'Realizado' and "Status" <> 'Realizado'
          then clock_timestamp() else realizado_em end
      where id = p_id and "Grupo" = v_group and revisao = p_revision
        and (p_status = 'Arquivado' or (p_status = 'Realizado' and recorrencia is null)
          or (p_status = 'Pendente' and "Status" = 'Realizado' and recorrencia is null));
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    return jsonb_build_object('saved', true);
  end if;

  if p_operation = 'convert-reminder' then
    update public."CompromissosAgendaPessoal"
      set lembrete = true, "Data" = null, "Hora" = null,
        recorrencia = null, recorrencia_valor = null, recorrencia_inicio = null,
        "Descrição" = p_description,
        "Status" = case when "Status" in ('Realizado', 'Arquivado') then "Status" else 'Agendado' end,
        responsavel_email = case when p_owner is null then responsavel_email else nullif(p_owner, 'group') end,
        compromisso_conjunto = case when p_owner is null then compromisso_conjunto else p_owner = 'group' end,
        autor_email = coalesce(autor_email, p_email),
        edicao_compartilhada = coalesce(p_shared_editing, edicao_compartilhada),
        revisao = revisao + 1
      where id = p_id and "Grupo" = v_group and revisao = p_revision and not lembrete;
    if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    return jsonb_build_object('saved', true);
  end if;

  v_observed_now := clock_timestamp() at time zone 'America/Sao_Paulo';
  v_now := date_trunc('minute', v_observed_now);

  if p_operation = 'calendar' then
    if p_date is null or p_date not between date '0001-01-01' and date '9999-12-31' then
      return jsonb_build_object('error', 'invalid_agenda');
    end if;
    v_from := greatest(date '0001-01-01', p_date - 14);
    v_until := least(date '9999-12-31', p_date + 14);

    with compromissos as (
      select * from public."CompromissosAgendaPessoal"
      where "Grupo" = v_group and "Status" <> 'Arquivado' and not lembrete
        and (p_owner is null or p_owner = 'group' or responsavel_email = p_owner)
    ), recorrentes as (
      select c.id, prevista, c."Hora" as hora, c."Descrição" as descricao,
        case when registro.realizado then 'Realizado' else 'Recorrente' end as status
      from compromissos c
      cross join lateral generate_series(
        greatest(0, public.farol_agenda_indice(c.recorrencia_inicio, c.recorrencia, v_from)),
        public.farol_agenda_indice(c.recorrencia_inicio, c.recorrencia, v_until)
      ) as serie(indice)
      cross join lateral public.farol_agenda_data(
        c.recorrencia_inicio, c.recorrencia, c.recorrencia_valor, serie.indice) as calendario(prevista)
      left join public."DatasRecorrentesAgendaPessoal" registro
        on registro.compromisso = c.id and registro.data_prevista = prevista
      where c.recorrencia_inicio <= v_until and prevista >= c.recorrencia_inicio
        and prevista between v_from and v_until
    ), eventos as (
      select id, "Data" as prevista, "Hora" as hora, "Descrição" as descricao,
        case when "Status" = 'Realizado' then 'Realizado'
          when "Data" + coalesce("Hora", time '23:59') < v_now then 'Atrasado' else 'Agendado' end as status
      from compromissos where "Data" between v_from and v_until
      union all
      select id, prevista, hora, descricao, status from recorrentes
      union all
      select c.id, r.data_prevista, c."Hora", c."Descrição", 'Realizado'
      from compromissos c
      join public."DatasRecorrentesAgendaPessoal" r on r.compromisso = c.id
      where r.realizado and r.data_prevista between v_from and v_until
        and not public.farol_agenda_data_vigente(c.recorrencia_inicio, c.recorrencia, c.recorrencia_valor, r.data_prevista)
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'date', prevista, 'time', to_char(hora, 'HH24:MI'),
      'description', descricao, 'status', status) order by prevista, hora asc nulls last, id), '[]'::jsonb)
      into v_entries from eventos;
    return jsonb_build_object('entries', v_entries, 'from', v_from, 'until', v_until, 'today', v_now::date);
  end if;

  if p_operation in ('recurrence-dates', 'recurrence-status') then
    if p_operation = 'recurrence-dates' then
      select * into v_item from public."CompromissosAgendaPessoal"
        where id = p_id and "Grupo" = v_group and (recorrencia_inicio is not null or lembrete) for update;
      if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    elsif v_item.recorrencia_inicio is null then
      return jsonb_build_object('error', 'agenda_conflict');
    end if;

    if v_item.lembrete then
      select coalesce(jsonb_agg(jsonb_build_object('date', data_prevista, 'done', realizado,
        'previousSchedule', true) order by data_prevista), '[]'::jsonb) into v_entries
      from (
        select data_prevista, realizado from public."DatasRecorrentesAgendaPessoal"
        where compromisso = p_id order by data_prevista limit 21 offset p_offset
      ) datas;
      return jsonb_build_object('dates', v_entries - 20, 'hasMore', jsonb_array_length(v_entries) = 21,
        'readOnly', true, 'revision', v_item.revisao);
    end if;

    if p_operation = 'recurrence-status' then
      if v_item."Status" = 'Arquivado' or v_item.revisao is distinct from p_revision or p_done is null then
        return jsonb_build_object('error', 'agenda_conflict');
      end if;
      v_index := public.farol_agenda_indice(v_item.recorrencia_inicio, v_item.recorrencia, p_date);
      v_current_date := public.farol_agenda_data_vigente(v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, p_date);
      select * into v_summary from public.farol_agenda_pendencia(
        p_id, v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, v_item."Hora", v_now);
      if (not v_current_date or v_index > v_summary.futuro) and not exists (
        select from public."DatasRecorrentesAgendaPessoal" where compromisso = p_id and data_prevista = p_date
      ) then return jsonb_build_object('error', 'invalid_agenda_occurrence'); end if;
      insert into public."DatasRecorrentesAgendaPessoal" as registro (compromisso, data_prevista, realizado, realizado_em)
        values (p_id, p_date, p_done, case when p_done then clock_timestamp() end)
        on conflict (compromisso, data_prevista) do update set
          realizado = excluded.realizado,
          realizado_em = case when registro.realizado = excluded.realizado then registro.realizado_em
            else excluded.realizado_em end;
      if p_done and v_current_date then
        v_date := public.farol_agenda_data(v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, v_index + 1);
        if v_date is not null then
          insert into public."DatasRecorrentesAgendaPessoal" (compromisso, data_prevista) values (p_id, v_date)
            on conflict do nothing;
        end if;
      end if;
      return jsonb_build_object('saved', true);
    end if;

    select * into v_summary from public.farol_agenda_pendencia(
      p_id, v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, v_item."Hora", v_now);
    with salvas as (
      select data_prevista, public.farol_agenda_data_vigente(
        v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, data_prevista) as vigente
      from public."DatasRecorrentesAgendaPessoal" where compromisso = p_id
    )
    select greatest(v_summary.futuro, public.farol_agenda_indice(v_item.recorrencia_inicio, v_item.recorrencia,
      max(data_prevista) filter (where vigente))), count(*) filter (where not vigente)
      into v_last, v_old_count from salvas;

    -- Mesmo que todas as datas antigas venham antes das vigentes, estas posições já ficaram para trás.
    v_skip := greatest(0, p_offset - v_old_count);
    with agenda_atual as (
      select public.farol_agenda_data(v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, indice) as prevista
      from generate_series(v_summary.primeiro + v_skip, least(v_last, v_summary.primeiro + p_offset + 20)) indice
    ), pagina as (
      select prevista, false as anterior from agenda_atual where prevista is not null
      union all
      select data_prevista, true from public."DatasRecorrentesAgendaPessoal"
      where compromisso = p_id and not public.farol_agenda_data_vigente(
        v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, data_prevista)
    ), ordenada as (
      select prevista, anterior from pagina order by prevista limit 21 offset (p_offset - v_skip)
    )
    select coalesce(jsonb_agg(jsonb_build_object('date', prevista, 'done', coalesce(registro.realizado, false),
      'late', not coalesce(registro.realizado, false) and prevista + coalesce(v_item."Hora", time '23:59') < v_now,
      'previousSchedule', anterior) order by prevista), '[]'::jsonb) into v_entries
    from ordenada
    left join public."DatasRecorrentesAgendaPessoal" registro on registro.compromisso = p_id and registro.data_prevista = prevista;
    return jsonb_build_object('dates', v_entries - 20, 'hasMore', jsonb_array_length(v_entries) = 21,
      'archived', v_item."Status" = 'Arquivado', 'revision', v_item.revisao,
      'canMaintain', v_item.edicao_compartilhada or v_item.autor_email is null or v_item.autor_email = p_email);
  end if;

  if v_reminder or p_operation in ('create', 'edit') then
    if v_reminder and (p_date is not null or p_time is not null
      or p_recurrence is not null or p_recurrence_value is not null or p_status is not null) then
      return jsonb_build_object('error', 'invalid_agenda_reminder');
    end if;
    v_status := case
      when p_operation = 'edit' and p_status in ('Realizado', 'Arquivado') then p_status
      when p_recurrence is not null then 'Agendado'
      when p_date + coalesce(p_time, time '23:59') < v_now then 'Atrasado'
      else 'Agendado'
    end;
    if p_operation in ('create', 'create-reminder') then
      if p_recurrence is not null and p_recurrence_start is null then
        return jsonb_build_object('error', 'invalid_agenda_recurrence_start');
      end if;
      insert into public."CompromissosAgendaPessoal"
        (id, "Grupo", "Data", "Hora", "Descrição", "Status", recorrencia, recorrencia_valor, responsavel_email,
          autor_email, compromisso_conjunto, lembrete, recorrencia_inicio, edicao_compartilhada)
        values (p_id, v_group, p_date, p_time, p_description, v_status, p_recurrence, p_recurrence_value,
          nullif(coalesce(p_owner, p_email), 'group'), p_email, p_owner is not distinct from 'group', v_reminder, p_recurrence_start,
          coalesce(p_shared_editing, false))
        on conflict (id) do nothing returning * into v_item;
      if not found then
        select * into v_item from public."CompromissosAgendaPessoal" where id = p_id and "Grupo" = v_group;
        if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
        if v_item.autor_email is distinct from p_email then return jsonb_build_object('error', 'agenda_not_owner'); end if;
        return jsonb_build_object('saved', true);
      end if;
    else
      if v_item.recorrencia is not null and v_status = 'Realizado' then return jsonb_build_object('error', 'agenda_conflict'); end if;
      if v_item.revisao is distinct from p_revision or v_item.lembrete <> v_reminder
        or (v_item.recorrencia is null) <> (p_recurrence is null) then
        return jsonb_build_object('error', 'agenda_conflict');
      end if;
      v_start := coalesce(p_recurrence_start, v_item.recorrencia_inicio);
      if (v_item.recorrencia, v_item.recorrencia_valor) is distinct from (p_recurrence, p_recurrence_value)
        and exists (select from public."DatasRecorrentesAgendaPessoal" where compromisso = p_id and realizado) then
        return jsonb_build_object('error', 'agenda_recurrence_locked');
      end if;
      update public."CompromissosAgendaPessoal"
        set "Data" = p_date, "Hora" = p_time, "Descrição" = p_description,
          "Status" = case when lembrete then "Status" else v_status end,
          realizado_em = case when not lembrete and v_status = 'Realizado' and "Status" <> 'Realizado'
            then clock_timestamp() else realizado_em end,
          recorrencia = p_recurrence, recorrencia_valor = p_recurrence_value, recorrencia_inicio = v_start, revisao = revisao + 1,
          autor_email = coalesce(autor_email, p_email),
          edicao_compartilhada = coalesce(p_shared_editing, edicao_compartilhada),
          responsavel_email = case when p_owner is null then responsavel_email else nullif(p_owner, 'group') end,
          compromisso_conjunto = case when p_owner is null then compromisso_conjunto else p_owner = 'group' end
        where id = p_id and "Grupo" = v_group and revisao = p_revision
          and lembrete = v_reminder
          and (recorrencia is null) = (p_recurrence is null)
          and (recorrencia is null or v_status <> 'Realizado') returning * into v_item;
      if not found then return jsonb_build_object('error', 'agenda_conflict'); end if;
    end if;
    if v_item.recorrencia_inicio is not null then
      v_date := public.farol_agenda_data(v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, 0);
      if v_date < v_item.recorrencia_inicio then
        v_date := public.farol_agenda_data(v_item.recorrencia_inicio, v_item.recorrencia, v_item.recorrencia_valor, 1);
      end if;
      if v_date is not null then
        insert into public."DatasRecorrentesAgendaPessoal" (compromisso, data_prevista) values (p_id, v_date) on conflict do nothing;
      end if;
    end if;
    return jsonb_build_object('saved', true);
  end if;

  if v_listing then
    if p_filter = 'Realizado' and p_offset = 0 then
      select (greatest((count(*) filter (where ordem < v_observed_now)) - 1, 0)/50)::integer * 50
        into v_realized_offset
      from (
        select coalesce("Data" + coalesce("Hora", time '23:59'), realizado_em at time zone 'America/Sao_Paulo') as ordem
        from public."CompromissosAgendaPessoal"
        where "Grupo" = v_group and "Status" = 'Realizado'
          and (p_owner is null or p_owner = 'group' or responsavel_email = p_owner)
          and (p_operation = 'list-with-reminders' or not lembrete)
        union all
        select datas.data_prevista + coalesce(compromisso."Hora", time '23:59')
        from public."CompromissosAgendaPessoal" compromisso
        join public."DatasRecorrentesAgendaPessoal" datas on datas.compromisso = compromisso.id and datas.realizado
        where compromisso."Grupo" = v_group and compromisso."Status" <> 'Arquivado'
          and compromisso.recorrencia_inicio is not null
          and (p_owner is null or p_owner = 'group' or compromisso.responsavel_email = p_owner)
      ) realizados;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'date', data, 'time', to_char(hora, 'HH24:MI'),
      'description', descricao, 'status', status_exibido, 'revision', revisao, 'occurrenceDate', ocorrencia,
      'completedAt', coalesce(baixa_ocorrencia, realizado_em), 'beforeNow', ordem_realizado < v_observed_now,
      'recurrence', recorrencia, 'recurrenceValue', recorrencia_valor, 'recurrenceStart', recorrencia_inicio,
      'nextPending', pendente, 'nextScheduled', proxima, 'elapsedDates', futuro - primeiro,
      'owner', responsavel_email, 'joint', compromisso_conjunto, 'reminder', lembrete,
      'canMaintain', edicao_compartilhada or autor_email is null or autor_email = p_email,
      'needsOwner', autor_email is null, 'sharedEditing', edicao_compartilhada,
      'hasRecurrenceHistory', lembrete and exists (
        select from public."DatasRecorrentesAgendaPessoal" where compromisso = pagina.id
      ))
      order by ordem_realizado asc nulls last, vencimento, ordem_recorrencia, pendente, recorrencia_valor, data, hora, id), '[]'::jsonb)
      into v_entries
    from (
      select compromissos.*, primeiro, futuro, pendente, proxima, ocorrencia, baixa_ocorrencia,
        case when p_filter = 'Realizado' then coalesce(coalesce(ocorrencia, data) + coalesce(hora, time '23:59'),
          realizado_em at time zone 'America/Sao_Paulo') end as ordem_realizado,
        case when v_combined then coalesce(ocorrencia, data) + coalesce(hora, time '23:59') end as vencimento,
        case when ocorrencia is null then status
          when p_filter = 'Realizado' then 'Realizado'
          when ocorrencia + coalesce(hora, time '23:59') < v_now then 'Atrasado' else 'Agendado' end as status_exibido
      from (
        select id, "Data" as data, "Hora" as hora, "Descrição" as descricao, realizado_em, revisao, recorrencia, recorrencia_valor,
          responsavel_email, autor_email, compromisso_conjunto, lembrete, recorrencia_inicio, edicao_compartilhada,
          case when lembrete then 2 when recorrencia is not null then 1 else 0 end as ordem_recorrencia,
          case when "Status" in ('Realizado', 'Arquivado') then "Status"
            when lembrete then 'Lembrete'
            when recorrencia is not null then 'Recorrente'
            when "Data" + coalesce("Hora", time '23:59') < v_now then 'Atrasado' else 'Agendado' end as status
        from public."CompromissosAgendaPessoal"
        where "Grupo" = v_group and (p_owner is null or p_owner = 'group' or responsavel_email = p_owner)
          and (p_operation = 'list-with-reminders' or p_filter = 'Lembretes' or not lembrete)
      ) compromissos
      left join lateral public.farol_agenda_pendencia(id, recorrencia_inicio, recorrencia, recorrencia_valor, hora, v_now) on true
      cross join lateral (
        select null::date as ocorrencia, null::timestamptz as baixa_ocorrencia
        where status <> 'Recorrente' or (not v_combined and p_filter <> 'Realizado')
        union all
        select prevista, null::timestamptz
        from (
          select public.farol_agenda_data(recorrencia_inicio, recorrencia, recorrencia_valor, indice) as prevista
          from generate_series(primeiro, futuro) indice
          where v_combined and status = 'Recorrente'
          union
          select data_prevista from public."DatasRecorrentesAgendaPessoal"
          where v_combined and status = 'Recorrente' and compromisso = id and not realizado
        ) datas
        where prevista is not null and not exists (
          select from public."DatasRecorrentesAgendaPessoal"
          where compromisso = id and data_prevista = prevista and realizado
        )
        union all
        select data_prevista, datas.realizado_em from public."DatasRecorrentesAgendaPessoal" datas
        where p_filter = 'Realizado' and status = 'Recorrente'
          and recorrencia_inicio is not null and datas.compromisso = id and datas.realizado
      ) ocorrencias
      where p_filter = 'Todos' or status = p_filter
        or (p_filter = 'Lembretes' and status = 'Lembrete')
        or (p_filter = 'Atrasado/Agendado' and status in ('Atrasado', 'Agendado'))
        or (v_combined and status in ('Atrasado', 'Agendado', 'Recorrente'))
        or (p_filter = 'Realizado' and status = 'Recorrente' and ocorrencia is not null)
      order by ordem_realizado asc nulls last, vencimento, ordem_recorrencia, pendente, recorrencia_valor, data, hora, id
      limit 51 offset p_offset
    ) pagina;
    return jsonb_build_object('hasMore', jsonb_array_length(v_entries) = 51, 'entries', v_entries - 50, 'members', v_members,
      'realizedOffset', v_realized_offset);
  end if;

  return jsonb_build_object('error', 'invalid_agenda');
end;
$$;

revoke all on function public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer, text, date, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.farol_personal_agenda(text, text, text, text, integer, uuid, date, time, text, text, integer, text, integer, text, date, boolean, boolean)
  to service_role;

notify pgrst, 'reload schema';
commit;
