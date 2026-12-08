-- =====================================================================
-- QUEM SOU EU? — Migração 2
--   * ordem dos jogadores (participants.position)
--   * vez da rodada (rooms.turn_participant_id) + passar a vez
--   * re-sorteio parcial (só os participantes escolhidos)
--   * fotos dos personagens (characters.image_url)
-- Mantém o modelo de segurança da migração 1: nada novo é legível
-- diretamente; tudo via funções com autorização interna.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Colunas novas
-- ---------------------------------------------------------------------
alter table public.characters add column if not exists image_url text;
alter table public.characters add column if not exists image_checked_at timestamptz;
do $$ begin
  alter table public.characters add constraint characters_image_url_chk
    check (image_url is null or image_url = '' or (image_url ~ '^https://' and length(image_url) <= 1000));
exception when duplicate_object then null; end $$;

alter table public.participants add column if not exists position int not null default 0;
update public.participants p set position = s.rn
  from (select id, row_number() over (partition by room_id order by created_at) rn from public.participants) s
 where s.id = p.id and p.position = 0;

alter table public.rooms add column if not exists turn_participant_id uuid
  references public.participants(id) on delete set null;

-- ---------------------------------------------------------------------
-- Conjunto de personagens disponíveis para uma sala (uso interno)
-- ---------------------------------------------------------------------
create or replace function public.room_pool(p_room uuid, p_category uuid default null)
returns table (character_id uuid, name_norm text, category_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ch.id, ch.name_norm, ch.category_id
  from public.characters ch
  join public.categories c on c.id = ch.category_id
  join public.rooms r on r.id = p_room
  where c.active and ch.active
    and (p_category is null or ch.category_id = p_category)
    and (r.category_mode <> 'selected' or exists (
          select 1 from public.room_categories rc where rc.room_id = p_room and rc.category_id = c.id))
    and not exists (select 1 from public.room_excluded_characters x where x.room_id = p_room and x.character_id = ch.id);
$$;

-- Sorteia personagens para UM CONJUNTO de participantes, mantendo os demais.
-- Nunca devolve nomes: só a quantidade atribuída.
create or replace function public.assign_characters(p_room uuid, p_participants uuid[], p_category uuid, p_avoid_previous boolean)
returns int
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_n int := coalesce(array_length(p_participants, 1), 0);
  v_pool int;
  v_without_prev int;
  v_ins int;
begin
  if v_n = 0 then return 0; end if;

  create temporary table if not exists _pool (character_id uuid, name_norm text, category_id uuid) on commit drop;
  truncate _pool;
  insert into _pool select * from public.room_pool(p_room, p_category);

  -- personagens de quem NÃO está sendo re-sorteado continuam em jogo: ficam de fora
  delete from _pool where name_norm in (
    select c.name_norm from public.assignments a join public.characters c on c.id = a.character_id
    where a.room_id = p_room and not (a.participant_id = any(p_participants)));

  -- se der, evita devolver a alguém o mesmo personagem que já tinha
  if p_avoid_previous then
    select count(distinct name_norm) into v_without_prev from _pool where name_norm not in (
      select c.name_norm from public.assignments a join public.characters c on c.id = a.character_id
      where a.participant_id = any(p_participants));
    if v_without_prev >= v_n then
      delete from _pool where name_norm in (
        select c.name_norm from public.assignments a join public.characters c on c.id = a.character_id
        where a.participant_id = any(p_participants));
    end if;
  end if;

  select count(distinct name_norm) into v_pool from _pool;
  if v_pool < v_n then
    raise exception 'Personagens insuficientes: % disponíveis para % participantes', v_pool, v_n using errcode = '22023';
  end if;

  delete from public.assignments where participant_id = any(p_participants);

  with pick as (
    select character_id, row_number() over (order by gen_random_uuid()) rn
    from (select distinct on (name_norm) character_id from _pool order by name_norm, gen_random_uuid()) d
  ), ppl as (
    select id, row_number() over (order by gen_random_uuid()) rn
    from unnest(p_participants) as u(id)
  )
  insert into public.assignments (participant_id, room_id, character_id)
  select ppl.id, p_room, pick.character_id from ppl join pick using (rn);
  get diagnostics v_ins = row_count;
  return v_ins;
end;
$$;

create or replace function public.first_in_order(p_room uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select id from public.participants where room_id = p_room order by position, created_at limit 1;
$$;

-- Próximo da ordem (com volta ao primeiro). Uso interno.
create or replace function public.advance_turn(p_room uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare cur public.participants; v_next uuid;
begin
  select p.* into cur from public.rooms r join public.participants p on p.id = r.turn_participant_id where r.id = p_room;
  if cur.id is not null then
    select id into v_next from public.participants
     where room_id = p_room and (position, created_at) > (cur.position, cur.created_at)
     order by position, created_at limit 1;
  end if;
  v_next := coalesce(v_next, public.first_in_order(p_room));
  update public.rooms set turn_participant_id = v_next where id = p_room;
  return v_next;
end;
$$;

-- ---------------------------------------------------------------------
-- SORTEIO completo (substitui a versão da migração 1)
-- ---------------------------------------------------------------------
create or replace function public.admin_start_draw(p_room uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare r public.rooms; v_ids uuid[]; v_n int; v_cat uuid; v_ins int;
begin
  r := public.assert_room_owner(p_room);
  select * into r from public.rooms where id = p_room for update;
  if r.status <> 'lobby' then
    raise exception 'O sorteio já foi realizado. Use "Sortear novamente" ou reinicie a partida.' using errcode = '55000';
  end if;
  select array_agg(id order by position, created_at) into v_ids from public.participants where room_id = p_room;
  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n < 2 then
    raise exception 'São necessários pelo menos 2 participantes' using errcode = '22023';
  end if;

  if r.category_mode = 'random' then
    select category_id into v_cat from (
      select category_id from public.room_pool(p_room) group by category_id having count(distinct name_norm) >= v_n
    ) t order by gen_random_uuid() limit 1;
    if v_cat is null then
      raise exception 'Nenhuma categoria ativa tem personagens suficientes para % participantes', v_n using errcode = '22023';
    end if;
  end if;

  delete from public.assignments where room_id = p_room;
  v_ins := public.assign_characters(p_room, v_ids, v_cat, false);

  update public.rooms
     set status = 'playing', started_at = now(), round = round + 1, drawn_category_id = v_cat,
         turn_participant_id = public.first_in_order(p_room)
   where id = p_room;

  return jsonb_build_object('assigned', v_ins);
end;
$$;

-- RE-SORTEIO PARCIAL: só os participantes escolhidos recebem personagem novo.
create or replace function public.admin_redraw(p_room uuid, p_participants uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare r public.rooms; v_ids uuid[]; v_ins int;
begin
  r := public.assert_room_owner(p_room);
  select * into r from public.rooms where id = p_room for update;
  if r.status <> 'playing' then
    raise exception 'O re-sorteio só vale para partidas em andamento' using errcode = '55000';
  end if;
  select array_agg(id) into v_ids from public.participants
   where room_id = p_room and id = any(coalesce(p_participants, '{}'));
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    raise exception 'Selecione ao menos um participante' using errcode = '22023';
  end if;
  if r.category_mode = 'random' and r.drawn_category_id is null then
    raise exception 'A categoria sorteada não existe mais. Reinicie a partida.' using errcode = '55000';
  end if;
  v_ins := public.assign_characters(p_room, v_ids, case when r.category_mode = 'random' then r.drawn_category_id end, true);
  if r.turn_participant_id is null then
    update public.rooms set turn_participant_id = public.first_in_order(p_room) where id = p_room;
  end if;
  return jsonb_build_object('assigned', v_ins);
end;
$$;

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
  update public.rooms set status = 'lobby', started_at = null, drawn_category_id = null, turn_participant_id = null
   where id = p_room;
end;
$$;

-- ---------------------------------------------------------------------
-- VEZ
-- ---------------------------------------------------------------------
create or replace function public.admin_next_turn(p_room uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  if r.status <> 'playing' then raise exception 'A partida não está em andamento' using errcode = '55000'; end if;
  perform public.advance_turn(p_room);
end;
$$;

create or replace function public.admin_set_turn(p_room uuid, p_participant uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  if r.status <> 'playing' then raise exception 'A partida não está em andamento' using errcode = '55000'; end if;
  if not exists (select 1 from public.participants where id = p_participant and room_id = p_room) then
    raise exception 'Participante não encontrado' using errcode = 'P0002';
  end if;
  update public.rooms set turn_participant_id = p_participant where id = p_room;
end;
$$;

-- O participante da vez encerra a própria vez.
create or replace function public.player_next_turn(p_participant uuid, p_secret text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare me public.participants; r public.rooms;
begin
  if p_participant is null or p_secret is null or length(p_secret) < 20 then
    raise exception 'Sessão inválida' using errcode = '28000';
  end if;
  select * into me from public.participants
   where id = p_participant and session_hash = public.sha256_hex(p_secret) and not link_revoked;
  if me.id is null then raise exception 'Sessão inválida' using errcode = '28000'; end if;
  select * into r from public.rooms where id = me.room_id for update;
  if r.status <> 'playing' then raise exception 'A partida não está em andamento' using errcode = '55000'; end if;
  if r.turn_participant_id is distinct from me.id then
    raise exception 'Não é a sua vez' using errcode = '42501';
  end if;
  perform public.advance_turn(r.id);
end;
$$;

-- ---------------------------------------------------------------------
-- ORDEM DOS JOGADORES
-- ---------------------------------------------------------------------
create or replace function public.admin_reorder_participants(p_room uuid, p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_room_owner(p_room);
  if (select count(*) from public.participants where room_id = p_room) <> coalesce(array_length(p_ids, 1), 0)
     or exists (select 1 from public.participants where room_id = p_room and not (id = any(p_ids)))
     or (select count(distinct x) from unnest(p_ids) x) <> array_length(p_ids, 1) then
    raise exception 'Lista de participantes inválida. Atualize a página.' using errcode = '22023';
  end if;
  update public.participants p set position = u.ord
    from unnest(p_ids) with ordinality as u(id, ord)
   where p.id = u.id and p.room_id = p_room;
end;
$$;

-- Participantes podem entrar também durante a partida (ficam sem personagem
-- até o host usar "Sortear novamente" para eles).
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
  if r.status = 'finished' then
    raise exception 'A partida foi encerrada. Reinicie para adicionar participantes.' using errcode = '55000';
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
  insert into public.participants (room_id, name, position)
  values (p_room, public.clean_name(p_name),
          coalesce((select max(position) from public.participants where room_id = p_room), 0) + 1)
  returning id into v_id;
  v_token := public.new_link_for(v_id);
  return jsonb_build_object('id', v_id, 'link_token', v_token);
end;
$$;

-- Visão administrativa: ordem e vez. Continua SEM personagens e SEM fotos.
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
      'turn_participant_id', r.turn_participant_id,
      'drawn_category', (select name from public.categories where id = r.drawn_category_id)
    ),
    'category_ids', coalesce((select jsonb_agg(category_id) from public.room_categories where room_id = r.id), '[]'::jsonb),
    'pool', public.room_pool_count(r.id),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'position', p.position,
        'link_token', case when p.claimed_at is null and not p.link_revoked then p.link_token end,
        'claimed', p.claimed_at is not null,
        'revoked', p.link_revoked,
        'last_seen_at', p.last_seen_at,
        'has_character', exists (select 1 from public.assignments a where a.participant_id = p.id)
      ) order by p.position, p.created_at)
      from public.participants p where p.room_id = r.id
    ), '[]'::jsonb),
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

-- ---------------------------------------------------------------------
-- VISÃO DO PARTICIPANTE (substitui a versão da migração 1)
-- Continua nunca selecionando a atribuição do próprio participante.
-- ---------------------------------------------------------------------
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
    'me', jsonb_build_object('id', me.id, 'name', me.name, 'position', me.position),
    'room', jsonb_build_object('name', r.name, 'status', r.status, 'round', r.round,
                               'turn_participant_id', case when r.status = 'playing' then r.turn_participant_id end,
                               'category', (select name from public.categories where id = r.drawn_category_id)),
    'others', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'name', p.name,
               'position', p.position,
               'character', case when v_show then c.name end,
               'character_id', case when v_show then c.id end,
               'character_category', case when v_show then cat.name end,
               'image_url', case when v_show then c.image_url end,
               'needs_image', case when v_show then c.id is not null and c.image_checked_at is null end
             ) order by p.position, p.created_at)
      from public.participants p
      left join public.assignments a on a.participant_id = p.id and v_show
      left join public.characters c on c.id = a.character_id
      left join public.categories cat on cat.id = c.category_id
      where p.room_id = me.room_id
        and p.id <> me.id          -- <<< a própria identidade jamais entra no resultado
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- FOTOS
-- ---------------------------------------------------------------------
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
      'hidden_active_count', coalesce(s.hidden_active_count, 0),
      'with_image', coalesce(s.with_image, 0),
      'unchecked_images', coalesce(s.unchecked, 0)
    ) order by c.name)
    from public.categories c
    left join lateral (
      select count(*) total,
             count(*) filter (where ch.active) active_count,
             count(*) filter (where ch.hidden) hidden_count,
             count(*) filter (where ch.hidden and ch.active) hidden_active_count,
             count(*) filter (where coalesce(ch.image_url, '') <> '') with_image,
             count(*) filter (where ch.image_checked_at is null) unchecked
      from public.characters ch where ch.category_id = c.id
    ) s on true
  ), '[]'::jsonb);
end;
$$;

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
                                  'image_url', nullif(c.image_url, ''),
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

-- Host define/limpa a foto de um personagem VISÍVEL.
--   p_url = 'https://...' -> usa essa foto
--   p_url = ''           -> sem foto (não busca automaticamente)
--   p_url = null         -> volta para a busca automática
create or replace function public.admin_set_character_image(p_id uuid, p_url text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_host();
  if p_url is not null and p_url <> '' and (p_url !~ '^https://' or length(p_url) > 1000) then
    raise exception 'Use um endereço de imagem começando com https://' using errcode = '22023';
  end if;
  update public.characters
     set image_url = nullif(trim(p_url), ''), image_checked_at = case when p_url is null then null else now() end
   where id = p_id and not hidden;
  if not found then raise exception 'Personagem não encontrado' using errcode = 'P0002'; end if;
end;
$$;

-- Servidor: personagens sem foto verificada de uma categoria (inclui ocultos;
-- os nomes ficam no servidor e nunca vão para o navegador do host).
create or replace function public.srv_characters_needing_image(p_category uuid, p_limit int default 40)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'category', (select name from public.categories where id = p_category),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name))
      from (select id, name from public.characters
            where category_id = p_category and image_checked_at is null
            order by created_at limit least(greatest(coalesce(p_limit, 40), 1), 100)) t
    ), '[]'::jsonb),
    'remaining', (select count(*) from public.characters where category_id = p_category and image_checked_at is null)
  );
$$;

-- Servidor: grava o resultado da busca. url null/'' = nada encontrado.
create or replace function public.srv_set_character_images(p_items jsonb)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n int;
begin
  update public.characters c
     set image_url = case when i.url ~ '^https://upload\.wikimedia\.org/' then i.url else null end,
         image_checked_at = now()
    from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as i(id uuid, url text)
   where c.id = i.id and c.image_checked_at is null;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------
-- PRIVILÉGIOS
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;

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
  public.admin_set_character_image(uuid, text),
  public.admin_list_rooms(),
  public.admin_create_room(text, text, uuid[], int),
  public.admin_update_room(uuid, text, text, uuid[], int),
  public.admin_delete_room(uuid),
  public.admin_get_room(uuid),
  public.admin_add_participant(uuid, text),
  public.admin_remove_participant(uuid),
  public.admin_regenerate_link(uuid),
  public.admin_revoke_link(uuid),
  public.admin_reorder_participants(uuid, uuid[]),
  public.admin_exclude_character(uuid, uuid, boolean),
  public.admin_start_draw(uuid),
  public.admin_redraw(uuid, uuid[]),
  public.admin_next_turn(uuid),
  public.admin_set_turn(uuid, uuid),
  public.admin_end_room(uuid),
  public.admin_restart_room(uuid)
to authenticated;

grant execute on function
  public.player_preview(text),
  public.player_claim(text),
  public.player_view(uuid, text),
  public.player_next_turn(uuid, text),
  public.srv_category_context(uuid),
  public.srv_import_ai(uuid, text[], boolean),
  public.srv_characters_needing_image(uuid, int),
  public.srv_set_character_images(jsonb),
  public.admin_whoami()
to service_role;
