-- =====================================================================
-- QUEM SOU EU? — Migração 4: placar da sala
--   * o host marca quem acertou o próprio personagem (ordem vale pontos:
--     1º = 3, 2º = 2, demais = 1); o placar soma todas as partidas da sala
--   * o jogador só vê o próprio personagem DEPOIS de ser marcado como
--     vencedor (o personagem gravado no acerto, nunca um sorteado depois)
-- =====================================================================

create table if not exists public.room_wins (
  id             uuid primary key default gen_random_uuid(),
  room_id        uuid not null references public.rooms(id) on delete cascade,
  participant_id uuid not null references public.participants(id) on delete cascade,
  round          int  not null,
  character_id   uuid references public.characters(id) on delete set null,
  place          int  not null,
  points         int  not null,
  created_at     timestamptz not null default clock_timestamp(),
  unique (participant_id, round)
);
create index if not exists room_wins_room_idx on public.room_wins(room_id, round);
alter table public.room_wins enable row level security;
revoke all on public.room_wins from public, anon, authenticated;

create or replace function public.win_points(p_place int)
returns int language sql immutable as $$ select case p_place when 1 then 3 when 2 then 2 else 1 end $$;

-- recalcula lugar/pontos de uma partida pela ordem dos acertos
create or replace function public.renumber_wins(p_room uuid, p_round int)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.room_wins w set place = o.rn, points = public.win_points(o.rn::int)
    from (select id, row_number() over (order by created_at, id) rn
            from public.room_wins where room_id = p_room and round = p_round) o
   where w.id = o.id;
$$;

create or replace function public.admin_mark_win(p_room uuid, p_participant uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms; v_char uuid; v_place int;
begin
  r := public.assert_room_owner(p_room);
  select * into r from public.rooms where id = p_room for update;
  if r.status <> 'playing' then raise exception 'A partida não está em andamento' using errcode = '55000'; end if;
  select a.character_id into v_char from public.assignments a
    join public.participants p on p.id = a.participant_id
   where a.participant_id = p_participant and p.room_id = p_room;
  if v_char is null then raise exception 'Este participante não tem personagem nesta partida' using errcode = '22023'; end if;
  if exists (select 1 from public.room_wins where participant_id = p_participant and round = r.round) then
    raise exception 'Este participante já acertou nesta partida' using errcode = '23505';
  end if;
  v_place := (select count(*) from public.room_wins where room_id = p_room and round = r.round) + 1;
  insert into public.room_wins (room_id, participant_id, round, character_id, place, points)
  values (p_room, p_participant, r.round, v_char, v_place, public.win_points(v_place));
  return jsonb_build_object('place', v_place, 'points', public.win_points(v_place));
end;
$$;

create or replace function public.admin_undo_win(p_room uuid, p_participant uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  perform 1 from public.rooms where id = p_room for update;
  delete from public.room_wins where room_id = p_room and participant_id = p_participant and round = r.round;
  perform public.renumber_wins(p_room, r.round);
end;
$$;

create or replace function public.admin_reset_scores(p_room uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_room_owner(p_room);
  delete from public.room_wins where room_id = p_room;
end;
$$;

-- Painel: pontos e acertos por participante. Continua SEM personagens e SEM fotos.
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
        'has_character', exists (select 1 from public.assignments a where a.participant_id = p.id),
        'score', coalesce((select sum(w.points) from public.room_wins w where w.participant_id = p.id), 0),
        'won_place', (select w.place from public.room_wins w where w.participant_id = p.id and w.round = r.round)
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

-- Jogador: placar e medalhas; o próprio personagem só depois de acertar.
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
    -- drawn_at: QUANDO o personagem atual foi sorteado (nunca qual). Serve para o
    -- celular zerar as anotações quando o jogador recebe um personagem novo.
    'me', jsonb_build_object('id', me.id, 'name', me.name, 'position', me.position,
                             'drawn_at', case when v_show then (select a.created_at from public.assignments a where a.participant_id = me.id) end,
                             'won_place', case when v_show then (select w.place from public.room_wins w where w.participant_id = me.id and w.round = r.round) end,
                             -- só depois que o host marca que ELE acertou: o personagem com que acertou
                             'revealed', case when v_show then (select c.name from public.room_wins w join public.characters c on c.id = w.character_id
                                                                where w.participant_id = me.id and w.round = r.round) end),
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
               'won_place', case when v_show then (select w.place from public.room_wins w where w.participant_id = p.id and w.round = r.round) end,
               'needs_image', case when v_show then c.id is not null and c.image_checked_at is null end
             ) order by p.position, p.created_at)
      from public.participants p
      left join public.assignments a on a.participant_id = p.id and v_show
      left join public.characters c on c.id = a.character_id
      left join public.categories cat on cat.id = c.category_id
      where p.room_id = me.room_id
        and p.id <> me.id          -- <<< a própria identidade jamais entra no resultado
    ), '[]'::jsonb),
    -- placar somado da sala (sem personagens)
    'scores', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'name', p.name,
               'total', coalesce((select sum(w.points) from public.room_wins w where w.participant_id = p.id), 0),
               'round_points', case when v_show then (select w.points from public.room_wins w where w.participant_id = p.id and w.round = r.round) end
             ) order by p.position, p.created_at)
      from public.participants p where p.room_id = me.room_id
    ), '[]'::jsonb),
    'games', (select count(distinct w.round) from public.room_wins w where w.room_id = me.room_id),
    -- último acerto da partida atual. O personagem do vencedor só aparece se
    -- for de OUTRO jogador (já visível) ou do próprio jogador que acertou.
    'last_win', case when v_show then (
      select jsonb_build_object('participant_id', w.participant_id, 'name', p.name, 'place', w.place, 'points', w.points,
                                'character', c.name, 'at', w.created_at)
      from public.room_wins w
      join public.participants p on p.id = w.participant_id
      join public.characters c on c.id = w.character_id
      where w.room_id = me.room_id and w.round = r.round
      order by w.created_at desc limit 1) end
  );
end;
$$;

revoke execute on function public.win_points(int), public.renumber_wins(uuid, int),
  public.admin_mark_win(uuid, uuid), public.admin_undo_win(uuid, uuid), public.admin_reset_scores(uuid),
  public.admin_get_room(uuid), public.player_view(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_mark_win(uuid, uuid), public.admin_undo_win(uuid, uuid),
  public.admin_reset_scores(uuid), public.admin_get_room(uuid) to authenticated;
grant execute on function public.player_view(uuid, text) to service_role;
