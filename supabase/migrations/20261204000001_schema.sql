-- =====================================================================
-- QUEM SOU EU? — Esquema do banco (Supabase / PostgreSQL)
--
-- Modelo de segurança:
--   * TODAS as tabelas têm RLS habilitado e NENHUMA política => nenhuma
--     linha é legível/alterável diretamente por anon ou authenticated.
--   * Todos os privilégios de tabela são revogados de anon/authenticated.
--   * O acesso acontece só por funções (RPC) SECURITY DEFINER que fazem a
--     autorização internamente:
--       - admin_*  : executáveis por "authenticated", exigem is_host().
--                    Nenhuma delas devolve identidades sorteadas.
--       - player_* : executáveis só por "service_role" (servidor Next.js),
--                    autenticadas por token/segredo do participante.
--                    player_view NUNCA seleciona a própria atribuição.
--       - srv_*    : executáveis só por "service_role" (geração por IA).
--   * A tabela "assignments" (quem é quem) não é exposta por nenhuma
--     função a não ser player_view, que exclui o próprio participante.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;
create extension if not exists unaccent with schema extensions;

-- ---------------------------------------------------------------------
-- Utilidades
-- ---------------------------------------------------------------------
create or replace function public.norm_name(p text)
returns text
language sql
stable
set search_path = public, extensions, pg_temp
as $$
  select lower(regexp_replace(trim(extensions.unaccent(coalesce(p, ''))), '\s+', ' ', 'g'));
$$;

create or replace function public.clean_name(p text)
returns text
language sql
immutable
as $$
  select regexp_replace(trim(coalesce(p, '')), '\s+', ' ', 'g');
$$;

-- token aleatório url-safe (padrão: 32 bytes = 256 bits)
create or replace function public.random_token(p_bytes int default 32)
returns text
language sql
volatile
set search_path = public, extensions, pg_temp
as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(p_bytes), 'base64'), '+/', '-_'), '=');
$$;

create or replace function public.sha256_hex(p text)
returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select encode(extensions.digest(p, 'sha256'), 'hex');
$$;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------
create table if not exists public.hosts (
  user_id    uuid primary key,
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(public.clean_name(name)) between 1 and 80),
  name_norm  text not null unique,
  ai_hint    text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.characters (
  id          uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories(id) on delete cascade,
  name        text not null check (length(public.clean_name(name)) between 1 and 120),
  name_norm   text not null,
  active      boolean not null default true,
  -- hidden = cadastrado no modo SURPRESA: o host não vê o nome
  hidden      boolean not null default false,
  source      text not null default 'manual' check (source in ('manual', 'import', 'ai', 'seed')),
  created_at  timestamptz not null default now(),
  unique (category_id, name_norm)
);
create index if not exists characters_category_idx on public.characters (category_id);
create index if not exists characters_norm_idx on public.characters (name_norm);

create table if not exists public.rooms (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null,
  name             text not null check (length(public.clean_name(name)) between 1 and 80),
  status           text not null default 'lobby' check (status in ('lobby', 'playing', 'finished')),
  category_mode    text not null default 'all' check (category_mode in ('all', 'selected', 'random')),
  max_participants int  not null default 12 check (max_participants between 2 and 100),
  drawn_category_id uuid references public.categories(id) on delete set null,
  round            int  not null default 0,
  started_at       timestamptz,
  created_at       timestamptz not null default now()
);

create table if not exists public.room_categories (
  room_id     uuid not null references public.rooms(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  primary key (room_id, category_id)
);

create table if not exists public.room_excluded_characters (
  room_id      uuid not null references public.rooms(id) on delete cascade,
  character_id uuid not null references public.characters(id) on delete cascade,
  primary key (room_id, character_id)
);

create table if not exists public.participants (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.rooms(id) on delete cascade,
  name          text not null check (length(public.clean_name(name)) between 1 and 40),
  -- token em texto só enquanto o link não foi usado (para o host copiar);
  -- vira NULL quando o participante entra no link.
  link_token    text,
  token_hash    text unique,          -- sha256 do token do link
  session_hash  text,                 -- sha256 do segredo de sessão do dispositivo
  claimed_at    timestamptz,
  last_seen_at  timestamptz,
  link_revoked  boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists participants_room_idx on public.participants (room_id);

-- QUEM É QUEM. Nenhuma função administrativa lê esta tabela.
create table if not exists public.assignments (
  participant_id uuid primary key references public.participants(id) on delete cascade,
  room_id        uuid not null references public.rooms(id) on delete cascade,
  character_id   uuid not null references public.characters(id) on delete cascade,
  created_at     timestamptz not null default now(),
  unique (room_id, character_id)
);

-- ---------------------------------------------------------------------
-- Triggers de normalização
-- ---------------------------------------------------------------------
create or replace function public.tg_normalize_name()
returns trigger
language plpgsql
set search_path = public, extensions, pg_temp
as $$
begin
  new.name := public.clean_name(new.name);
  new.name_norm := public.norm_name(new.name);
  return new;
end;
$$;

drop trigger if exists categories_norm on public.categories;
create trigger categories_norm before insert or update of name on public.categories
  for each row execute function public.tg_normalize_name();

drop trigger if exists characters_norm on public.characters;
create trigger characters_norm before insert or update of name on public.characters
  for each row execute function public.tg_normalize_name();

-- ---------------------------------------------------------------------
-- RLS: habilitado em tudo, SEM políticas (negação total por padrão)
-- ---------------------------------------------------------------------
alter table public.hosts                    enable row level security;
alter table public.categories               enable row level security;
alter table public.characters               enable row level security;
alter table public.rooms                    enable row level security;
alter table public.room_categories          enable row level security;
alter table public.room_excluded_characters enable row level security;
alter table public.participants             enable row level security;
alter table public.assignments              enable row level security;


-- ---------------------------------------------------------------------
-- Autorização do host
-- ---------------------------------------------------------------------
create or replace function public.is_host()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (select 1 from public.hosts h where h.user_id = auth.uid());
$$;

create or replace function public.assert_host()
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_host() then
    raise exception 'Acesso restrito ao host' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.assert_room_owner(p_room uuid)
returns public.rooms
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  perform public.assert_host();
  select * into r from public.rooms where id = p_room and owner_id = auth.uid();
  if not found then
    raise exception 'Sala não encontrada' using errcode = 'P0002';
  end if;
  return r;
end;
$$;

-- =====================================================================
-- BIBLIOTECA (host)
-- =====================================================================
create or replace function public.admin_whoami()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('user_id', auth.uid(), 'is_host', public.is_host());
$$;

create or replace function public.admin_list_categories()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_host();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'active', c.active, 'ai_hint', c.ai_hint,
      'total', coalesce(s.total, 0),
      'active_count', coalesce(s.active_count, 0),
      'hidden_count', coalesce(s.hidden_count, 0),
      'hidden_active_count', coalesce(s.hidden_active_count, 0)
    ) order by c.name)
    from public.categories c
    left join lateral (
      select count(*) total,
             count(*) filter (where ch.active) active_count,
             count(*) filter (where ch.hidden) hidden_count,
             count(*) filter (where ch.hidden and ch.active) hidden_active_count
      from public.characters ch where ch.category_id = c.id
    ) s on true
  ), '[]'::jsonb);
end;
$$;

create or replace function public.admin_save_category(p_id uuid, p_name text, p_active boolean default true, p_ai_hint text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  perform public.assert_host();
  if length(public.clean_name(p_name)) = 0 then
    raise exception 'Nome da categoria é obrigatório' using errcode = '22023';
  end if;
  if exists (select 1 from public.categories where name_norm = public.norm_name(p_name) and id is distinct from p_id) then
    raise exception 'Já existe uma categoria com esse nome' using errcode = '23505';
  end if;
  if p_id is null then
    insert into public.categories (name, active, ai_hint, name_norm)
    values (p_name, coalesce(p_active, true), nullif(trim(p_ai_hint), ''), '')
    returning id into v_id;
  else
    update public.categories
       set name = p_name, active = coalesce(p_active, active), ai_hint = nullif(trim(p_ai_hint), '')
     where id = p_id
    returning id into v_id;
    if v_id is null then raise exception 'Categoria não encontrada' using errcode = 'P0002'; end if;
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.admin_delete_category(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_host();
  if exists (
    select 1 from public.assignments a
    join public.characters c on c.id = a.character_id
    join public.rooms r on r.id = a.room_id
    where c.category_id = p_id and r.status = 'playing'
  ) then
    raise exception 'Há uma partida em andamento usando esta categoria. Encerre-a antes de excluir.' using errcode = '55000';
  end if;
  delete from public.categories where id = p_id;
end;
$$;

-- Lista personagens VISÍVEIS (os do modo surpresa nunca têm o nome devolvido).
create or replace function public.admin_list_characters(
  p_category uuid default null, p_search text default null,
  p_limit int default 100, p_offset int default 0, p_only_active boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare v_q text := nullif(public.norm_name(p_search), '');
begin
  perform public.assert_host();
  return jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(x order by x->>'name_sort')
      from (
        select jsonb_build_object('id', c.id, 'name', c.name, 'active', c.active, 'source', c.source,
                                  'category_id', c.category_id, 'category_name', cat.name,
                                  'name_sort', c.name_norm) x
        from public.characters c
        join public.categories cat on cat.id = c.category_id
        where not c.hidden
          and (p_category is null or c.category_id = p_category)
          and (v_q is null or c.name_norm like '%' || v_q || '%')
          and (not p_only_active or c.active)
        order by c.name_norm
        limit least(greatest(coalesce(p_limit, 100), 1), 500) offset greatest(coalesce(p_offset, 0), 0)
      ) t
    ), '[]'::jsonb),
    'total_visible', (
      select count(*) from public.characters c
      where not c.hidden
        and (p_category is null or c.category_id = p_category)
        and (v_q is null or c.name_norm like '%' || v_q || '%')
        and (not p_only_active or c.active)
    ),
    'hidden_count', (
      select count(*) from public.characters c
      where c.hidden and (p_category is null or c.category_id = p_category)
    )
  );
end;
$$;

create or replace function public.admin_save_character(p_id uuid, p_category uuid, p_name text, p_active boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid; v_cat uuid;
begin
  perform public.assert_host();
  if length(public.clean_name(p_name)) = 0 then
    raise exception 'Nome do personagem é obrigatório' using errcode = '22023';
  end if;
  if p_id is not null then
    select category_id into v_cat from public.characters where id = p_id and not hidden;
    if not found then raise exception 'Personagem não encontrado' using errcode = 'P0002'; end if;
  end if;
  v_cat := coalesce(p_category, v_cat);
  if not exists (select 1 from public.categories where id = v_cat) then
    raise exception 'Categoria não encontrada' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.characters
             where category_id = v_cat and name_norm = public.norm_name(p_name) and id is distinct from p_id) then
    raise exception 'Esse personagem já existe nesta categoria' using errcode = '23505';
  end if;
  if p_id is null then
    insert into public.characters (category_id, name, name_norm, active, source)
    values (v_cat, p_name, '', coalesce(p_active, true), 'manual')
    returning id into v_id;
  else
    update public.characters set name = p_name, category_id = v_cat, active = coalesce(p_active, active)
    where id = p_id and not hidden returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.admin_delete_characters(p_ids uuid[])
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n int;
begin
  perform public.assert_host();
  delete from public.characters where id = any(p_ids) and not hidden;
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function public.admin_set_characters_active(p_ids uuid[], p_active boolean)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n int;
begin
  perform public.assert_host();
  update public.characters set active = p_active where id = any(p_ids) and not hidden;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Ações em massa sobre os personagens ocultos (surpresa) de uma categoria,
-- sem revelar nomes.
create or replace function public.admin_hidden_action(p_category uuid, p_action text)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n int;
begin
  perform public.assert_host();
  if p_action = 'activate' then
    update public.characters set active = true where category_id = p_category and hidden;
  elsif p_action = 'deactivate' then
    update public.characters set active = false where category_id = p_category and hidden;
  elsif p_action = 'delete' then
    delete from public.characters where category_id = p_category and hidden;
  elsif p_action = 'reveal' then
    update public.characters set hidden = false where category_id = p_category and hidden;
  else
    raise exception 'Ação inválida' using errcode = '22023';
  end if;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Importação em lote (uso interno). Deduplica na lista e contra a categoria.
create or replace function public.import_characters_internal(p_category uuid, p_names text[], p_source text, p_hidden boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_inserted int; v_received int; v_valid int;
begin
  if not exists (select 1 from public.categories where id = p_category) then
    raise exception 'Categoria não encontrada' using errcode = 'P0002';
  end if;
  v_received := coalesce(array_length(p_names, 1), 0);

  with src as (
    select public.clean_name(n) as name, public.norm_name(n) as norm, ord
    from unnest(coalesce(p_names, '{}'::text[])) with ordinality as u(n, ord)
  ), valid as (
    select * from src where length(name) between 1 and 120 and length(norm) > 0
  ), dedup as (
    select distinct on (norm) name, norm from valid order by norm, ord
  ), ins as (
    insert into public.characters (category_id, name, name_norm, source, hidden)
    select p_category, d.name, d.norm, p_source, p_hidden from dedup d
    on conflict (category_id, name_norm) do nothing
    returning 1
  )
  select (select count(*) from ins), (select count(*) from valid) into v_inserted, v_valid;

  return jsonb_build_object(
    'received', v_received,
    'inserted', v_inserted,
    'duplicates', v_valid - v_inserted,
    'invalid', v_received - v_valid
  );
end;
$$;

create or replace function public.admin_import_characters(p_category uuid, p_names text[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_host();
  if coalesce(array_length(p_names, 1), 0) > 5000 then
    raise exception 'Máximo de 5000 nomes por importação' using errcode = '22023';
  end if;
  return public.import_characters_internal(p_category, p_names, 'import', false);
end;
$$;

-- ---------- Funções só do servidor (service_role) para a IA ----------
-- Nomes existentes (inclusive ocultos) para a IA evitar repetições.
create or replace function public.srv_category_context(p_category uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'ai_hint', c.ai_hint,
    'existing', coalesce((select jsonb_agg(ch.name order by ch.name_norm) from public.characters ch where ch.category_id = c.id), '[]'::jsonb)
  )
  from public.categories c where c.id = p_category;
$$;

create or replace function public.srv_import_ai(p_category uuid, p_names text[], p_hidden boolean)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select public.import_characters_internal(p_category, p_names, 'ai', p_hidden);
$$;

-- =====================================================================
-- SALAS (host). Nenhuma função abaixo devolve personagens sorteados.
-- =====================================================================
create or replace function public.room_pool_count(p_room uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms; v_best int; v_total int;
begin
  select * into r from public.rooms where id = p_room;
  if r.category_mode = 'random' then
    -- tamanho do pool de cada categoria ativa; mostra a menor e a maior
    select coalesce(max(cnt), 0) into v_best from (
      select count(distinct ch.name_norm) cnt
      from public.characters ch join public.categories c on c.id = ch.category_id
      where c.active and ch.active
        and not exists (select 1 from public.room_excluded_characters x where x.room_id = p_room and x.character_id = ch.id)
      group by c.id
    ) t;
    return jsonb_build_object('pool', v_best, 'mode', 'random');
  end if;
  select count(distinct ch.name_norm) into v_total
  from public.characters ch join public.categories c on c.id = ch.category_id
  where c.active and ch.active
    and (r.category_mode = 'all' or exists (select 1 from public.room_categories rc where rc.room_id = p_room and rc.category_id = c.id))
    and not exists (select 1 from public.room_excluded_characters x where x.room_id = p_room and x.character_id = ch.id);
  return jsonb_build_object('pool', v_total, 'mode', r.category_mode);
end;
$$;

create or replace function public.admin_list_rooms()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_host();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.name, 'status', r.status, 'category_mode', r.category_mode,
      'max_participants', r.max_participants, 'created_at', r.created_at,
      'participants', (select count(*) from public.participants p where p.room_id = r.id)
    ) order by r.created_at desc)
    from public.rooms r where r.owner_id = auth.uid()
  ), '[]'::jsonb);
end;
$$;

create or replace function public.set_room_categories(p_room uuid, p_mode text, p_categories uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_mode not in ('all', 'selected', 'random') then
    raise exception 'Modo de categorias inválido' using errcode = '22023';
  end if;
  delete from public.room_categories where room_id = p_room;
  if p_mode = 'selected' then
    if coalesce(array_length(p_categories, 1), 0) = 0 then
      raise exception 'Selecione ao menos uma categoria' using errcode = '22023';
    end if;
    insert into public.room_categories (room_id, category_id)
    select p_room, c.id from public.categories c where c.id = any(p_categories)
    on conflict do nothing;
  end if;
end;
$$;

create or replace function public.admin_create_room(p_name text, p_mode text, p_categories uuid[], p_max int)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  perform public.assert_host();
  insert into public.rooms (owner_id, name, category_mode, max_participants)
  values (auth.uid(), public.clean_name(p_name), p_mode, coalesce(p_max, 12))
  returning id into v_id;
  perform public.set_room_categories(v_id, p_mode, p_categories);
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.admin_update_room(p_room uuid, p_name text, p_mode text, p_categories uuid[], p_max int)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  if r.status <> 'lobby' then
    raise exception 'Só é possível alterar a sala antes do sorteio. Reinicie a partida para mudar.' using errcode = '55000';
  end if;
  if coalesce(p_max, r.max_participants) < (select count(*) from public.participants where room_id = p_room) then
    raise exception 'O máximo não pode ser menor que o número de participantes atuais' using errcode = '22023';
  end if;
  update public.rooms set name = public.clean_name(p_name), category_mode = p_mode,
         max_participants = coalesce(p_max, max_participants)
   where id = p_room;
  perform public.set_room_categories(p_room, p_mode, p_categories);
end;
$$;

create or replace function public.admin_delete_room(p_room uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_room_owner(p_room);
  delete from public.rooms where id = p_room;
end;
$$;

-- Visão administrativa da sala. Mostra quem tem personagem ("has_character"),
-- nunca QUAL personagem.
create or replace function public.admin_get_room(p_room uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', r.id, 'name', r.name, 'status', r.status, 'category_mode', r.category_mode,
      'max_participants', r.max_participants, 'round', r.round, 'started_at', r.started_at,
      'drawn_category', (select name from public.categories where id = r.drawn_category_id)
    ),
    'category_ids', coalesce((select jsonb_agg(category_id) from public.room_categories where room_id = r.id), '[]'::jsonb),
    'pool', public.room_pool_count(r.id),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name,
        'link_token', case when p.claimed_at is null and not p.link_revoked then p.link_token end,
        'claimed', p.claimed_at is not null,
        'revoked', p.link_revoked,
        'last_seen_at', p.last_seen_at,
        'has_character', exists (select 1 from public.assignments a where a.participant_id = p.id)
      ) order by p.created_at)
      from public.participants p where p.room_id = r.id
    ), '[]'::jsonb),
    -- personagens excluídos desta partida (só os visíveis na biblioteca)
    'excluded', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'category_name', cat.name) order by c.name_norm)
      from public.room_excluded_characters x
      join public.characters c on c.id = x.character_id and not c.hidden
      join public.categories cat on cat.id = c.category_id
      where x.room_id = r.id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.new_link_for(p_participant uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_token text := public.random_token(32);
begin
  update public.participants
     set link_token = v_token, token_hash = public.sha256_hex(v_token),
         session_hash = null, claimed_at = null, link_revoked = false
   where id = p_participant;
  return v_token;
end;
$$;

create or replace function public.admin_add_participant(p_room uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms; v_id uuid; v_token text;
begin
  r := public.assert_room_owner(p_room);
  perform 1 from public.rooms where id = p_room for update;
  if r.status <> 'lobby' then
    raise exception 'Adicione participantes antes do sorteio (ou reinicie a partida).' using errcode = '55000';
  end if;
  if (select count(*) from public.participants where room_id = p_room) >= r.max_participants then
    raise exception 'A sala atingiu o máximo de participantes' using errcode = '22023';
  end if;
  if length(public.clean_name(p_name)) = 0 then
    raise exception 'Nome é obrigatório' using errcode = '22023';
  end if;
  if exists (select 1 from public.participants where room_id = p_room and public.norm_name(name) = public.norm_name(p_name)) then
    raise exception 'Já existe um participante com esse nome' using errcode = '23505';
  end if;
  insert into public.participants (room_id, name) values (p_room, public.clean_name(p_name)) returning id into v_id;
  v_token := public.new_link_for(v_id);
  return jsonb_build_object('id', v_id, 'link_token', v_token);
end;
$$;

create or replace function public.participant_room_owned(p_participant uuid)
returns public.rooms
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_room uuid;
begin
  select room_id into v_room from public.participants where id = p_participant;
  if v_room is null then raise exception 'Participante não encontrado' using errcode = 'P0002'; end if;
  return public.assert_room_owner(v_room);
end;
$$;

create or replace function public.admin_remove_participant(p_participant uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.participant_room_owned(p_participant);
  delete from public.participants where id = p_participant;
end;
$$;

-- Gera um link novo: o anterior deixa de funcionar e o dispositivo vinculado perde o acesso.
create or replace function public.admin_regenerate_link(p_participant uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.participant_room_owned(p_participant);
  return jsonb_build_object('link_token', public.new_link_for(p_participant));
end;
$$;

create or replace function public.admin_revoke_link(p_participant uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.participant_room_owned(p_participant);
  update public.participants
     set link_token = null, token_hash = null, session_hash = null, claimed_at = null, link_revoked = true
   where id = p_participant;
end;
$$;

create or replace function public.admin_exclude_character(p_room uuid, p_character uuid, p_excluded boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  if r.status <> 'lobby' then
    raise exception 'Altere exclusões antes do sorteio' using errcode = '55000';
  end if;
  if p_excluded then
    insert into public.room_excluded_characters (room_id, character_id)
    select p_room, id from public.characters where id = p_character and not hidden
    on conflict do nothing;
  else
    delete from public.room_excluded_characters where room_id = p_room and character_id = p_character;
  end if;
end;
$$;

-- SORTEIO. Devolve apenas contagens — nunca nomes.
create or replace function public.admin_start_draw(p_room uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  r public.rooms;
  v_n int;
  v_cat uuid;
  v_pool int;
  v_inserted int;
begin
  r := public.assert_room_owner(p_room);
  select * into r from public.rooms where id = p_room for update;  -- evita sorteio duplo concorrente
  if r.status <> 'lobby' then
    raise exception 'O sorteio já foi realizado. Reinicie a partida para sortear de novo.' using errcode = '55000';
  end if;

  select count(*) into v_n from public.participants where room_id = p_room;
  if v_n < 2 then
    raise exception 'São necessários pelo menos 2 participantes' using errcode = '22023';
  end if;

  create temporary table if not exists _pool (character_id uuid, name_norm text, category_id uuid) on commit drop;
  truncate _pool;

  insert into _pool
  select ch.id, ch.name_norm, ch.category_id
  from public.characters ch
  join public.categories c on c.id = ch.category_id
  where c.active and ch.active
    and (r.category_mode <> 'selected' or exists (
          select 1 from public.room_categories rc where rc.room_id = p_room and rc.category_id = c.id))
    and not exists (select 1 from public.room_excluded_characters x where x.room_id = p_room and x.character_id = ch.id);

  if r.category_mode = 'random' then
    -- escolhe aleatoriamente uma categoria que tenha personagens suficientes
    select category_id into v_cat from (
      select category_id from _pool group by category_id having count(distinct name_norm) >= v_n
    ) t order by gen_random_uuid() limit 1;
    if v_cat is null then
      raise exception 'Nenhuma categoria ativa tem personagens suficientes para % participantes', v_n using errcode = '22023';
    end if;
    delete from _pool where category_id <> v_cat;
  end if;

  select count(distinct name_norm) into v_pool from _pool;
  if v_pool < v_n then
    raise exception 'Personagens insuficientes: % disponíveis para % participantes', v_pool, v_n using errcode = '22023';
  end if;

  delete from public.assignments where room_id = p_room;

  -- 1 personagem por nome normalizado (evita o mesmo nome vindo de 2 categorias),
  -- embaralhado com gen_random_uuid() (fonte criptográfica), pareado com
  -- participantes também embaralhados.
  with pick as (
    select character_id, row_number() over (order by gen_random_uuid()) rn
    from (select distinct on (name_norm) character_id from _pool order by name_norm, gen_random_uuid()) d
  ), ppl as (
    select id, row_number() over (order by gen_random_uuid()) rn
    from public.participants where room_id = p_room
  )
  insert into public.assignments (participant_id, room_id, character_id)
  select ppl.id, p_room, pick.character_id from ppl join pick using (rn);
  get diagnostics v_inserted = row_count;

  update public.rooms
     set status = 'playing', started_at = now(), round = round + 1, drawn_category_id = v_cat
   where id = p_room;

  return jsonb_build_object('assigned', v_inserted, 'pool', v_pool);
end;
$$;

create or replace function public.admin_end_room(p_room uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  if r.status <> 'playing' then
    raise exception 'A partida não está em andamento' using errcode = '55000';
  end if;
  update public.rooms set status = 'finished' where id = p_room;
end;
$$;

-- Reinício autorizado: apaga o sorteio e volta para o lobby (links mantidos).
create or replace function public.admin_restart_room(p_room uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_room_owner(p_room);
  perform 1 from public.rooms where id = p_room for update;
  delete from public.assignments where room_id = p_room;
  update public.rooms set status = 'lobby', started_at = null, drawn_category_id = null where id = p_room;
end;
$$;

-- =====================================================================
-- PARTICIPANTE (somente service_role, chamado pelo servidor Next.js)
-- =====================================================================

-- Pré-visualização do link (sem identidades, sem efeitos colaterais).
create or replace function public.player_preview(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare p public.participants; r public.rooms;
begin
  if p_token is null or length(p_token) < 20 then return null; end if;
  select * into p from public.participants where token_hash = public.sha256_hex(p_token) and not link_revoked;
  if not found then return null; end if;
  select * into r from public.rooms where id = p.room_id;
  return jsonb_build_object('participant_id', p.id, 'name', p.name, 'room_name', r.name,
                            'claimed', p.claimed_at is not null);
end;
$$;

-- Vincula o link a um dispositivo (uso único). Devolve o segredo de sessão
-- que fica num cookie httpOnly. Depois disso o token do link sozinho não dá acesso.
create or replace function public.player_claim(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid; v_secret text := public.random_token(32);
begin
  if p_token is null or length(p_token) < 20 then
    raise exception 'Link inválido' using errcode = '28000';
  end if;
  update public.participants
     set session_hash = public.sha256_hex(v_secret), claimed_at = now(), last_seen_at = now(), link_token = null
   where token_hash = public.sha256_hex(p_token) and not link_revoked and claimed_at is null
  returning id into v_id;
  if v_id is null then
    raise exception 'Link inválido ou já utilizado em outro dispositivo' using errcode = '28000';
  end if;
  return jsonb_build_object('participant_id', v_id, 'session_secret', v_secret);
end;
$$;

-- A CONSULTA SEGURA. Para o participante autenticado devolve:
--   * o próprio nome (SEM personagem — a atribuição própria nunca é lida);
--   * nome e personagem dos DEMAIS participantes.
create or replace function public.player_view(p_participant uuid, p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare me public.participants; r public.rooms; v_show boolean;
begin
  if p_participant is null or p_secret is null or length(p_secret) < 20 then
    raise exception 'Sessão inválida' using errcode = '28000';
  end if;
  update public.participants set last_seen_at = now()
   where id = p_participant and session_hash = public.sha256_hex(p_secret) and not link_revoked
  returning * into me;
  if me.id is null then
    raise exception 'Sessão inválida' using errcode = '28000';
  end if;
  select * into r from public.rooms where id = me.room_id;
  v_show := r.status in ('playing', 'finished');

  return jsonb_build_object(
    'me', jsonb_build_object('id', me.id, 'name', me.name),
    'room', jsonb_build_object('name', r.name, 'status', r.status, 'round', r.round,
                               'category', (select name from public.categories where id = r.drawn_category_id)),
    'others', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'name', p.name,
               'character', case when v_show then c.name end
             ) order by p.created_at)
      from public.participants p
      left join public.assignments a on a.participant_id = p.id and v_show
      left join public.characters c on c.id = a.character_id
      where p.room_id = me.room_id
        and p.id <> me.id          -- <<< a própria identidade jamais entra no resultado
    ), '[]'::jsonb)
  );
end;
$$;

-- =====================================================================
-- PRIVILÉGIOS
-- =====================================================================
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

-- objetos futuros também nascem fechados
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- host (authenticated + is_host verificado dentro de cada função)
grant execute on function
  public.admin_whoami(),
  public.admin_list_categories(),
  public.admin_save_category(uuid, text, boolean, text),
  public.admin_delete_category(uuid),
  public.admin_list_characters(uuid, text, int, int, boolean),
  public.admin_save_character(uuid, uuid, text, boolean),
  public.admin_delete_characters(uuid[]),
  public.admin_set_characters_active(uuid[], boolean),
  public.admin_hidden_action(uuid, text),
  public.admin_import_characters(uuid, text[]),
  public.admin_list_rooms(),
  public.admin_create_room(text, text, uuid[], int),
  public.admin_update_room(uuid, text, text, uuid[], int),
  public.admin_delete_room(uuid),
  public.admin_get_room(uuid),
  public.admin_add_participant(uuid, text),
  public.admin_remove_participant(uuid),
  public.admin_regenerate_link(uuid),
  public.admin_revoke_link(uuid),
  public.admin_exclude_character(uuid, uuid, boolean),
  public.admin_start_draw(uuid),
  public.admin_end_room(uuid),
  public.admin_restart_room(uuid)
to authenticated;

-- servidor (service_role)
grant execute on function
  public.player_preview(text),
  public.player_claim(text),
  public.player_view(uuid, text),
  public.srv_category_context(uuid),
  public.srv_import_ai(uuid, text[], boolean),
  public.admin_whoami()
to service_role;
