-- =====================================================================
-- QUEM SOU EU? — Migração 8: a partida online só acaba quando o ÚLTIMO acerta
--   * se só sobrou quem está na vez, a vez continua com ele (nova vez)
--   * salas que ficaram sem vez por isso voltam sozinhas
-- Só corrige funções: a versão anterior do site continua funcionando.
-- =====================================================================

create or replace function public.online_next(p_room uuid)
returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.rooms; cur public.participants; v uuid;
begin
  select * into r from public.rooms where id = p_room;
  select * into cur from public.participants where id = r.turn_participant_id;
  with elig as (
    select p.id, p.position, p.created_at from public.participants p
     where p.room_id = p_room
       and exists (select 1 from public.assignments a where a.participant_id = p.id)
       and not exists (select 1 from public.room_wins w where w.participant_id = p.id and w.round = r.round)
  )
  select id into v from (
    select id, position, created_at,
           case when cur.id is null or (position, created_at) > (cur.position, cur.created_at) then 0 else 1 end grp
      from elig where cur.id is null or id <> cur.id
  ) t order by grp, position, created_at limit 1;
  -- só sobrou quem está na vez (os outros já acertaram): continua com ele
  if v is null and cur.id is not null and cur.room_id = p_room
     and exists (select 1 from public.assignments a where a.participant_id = cur.id)
     and not exists (select 1 from public.room_wins w where w.participant_id = cur.id and w.round = r.round) then
    v := cur.id;
  end if;
  return v;  -- null: todos acertaram
end;
$$;

-- passa a vez; se o próximo for a mesma pessoa (última sem acertar), começa uma vez nova
create or replace function public.online_advance(p_room uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid; cur uuid;
begin
  select turn_participant_id into cur from public.rooms where id = p_room for update;
  v := public.online_next(p_room);
  if v is not null and v = cur then
    update public.rooms set turn_started_at = now(), turn_seq = turn_seq + 1 where id = p_room;
  else
    update public.rooms set turn_participant_id = v where id = p_room;
  end if;
end;
$$;

create or replace function public.online_resolve(p_guess uuid, p_correct boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.online_guesses; v_place int; r public.rooms;
begin
  update public.online_guesses set status = case when p_correct then 'correct' else 'wrong' end, resolved_at = now()
   where id = p_guess and status = 'pending' returning * into g;
  if g.id is null then return; end if;
  if p_correct and not exists (select 1 from public.room_wins where participant_id = g.participant_id and round = g.round) then
    v_place := (select count(*) from public.room_wins where room_id = g.room_id and round = g.round) + 1;
    insert into public.room_wins (room_id, participant_id, round, character_id, place, points)
    values (g.room_id, g.participant_id, g.round, g.character_id, v_place, public.win_points(v_place));
    select * into r from public.rooms where id = g.room_id for update;
    if r.turn_participant_id = g.participant_id and r.round = g.round then
      perform public.online_advance(g.room_id);
    end if;
  end if;
end;
$$;

create or replace function public.online_tick(p_room uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g record;
begin
  -- palpites sem votos suficientes após 45 s: maioria dos votos dados; sem votos/empate = conferência do jogo
  for g in select id, auto_correct from public.online_guesses
            where room_id = p_room and status = 'pending' and created_at < now() - interval '45 seconds' loop
    perform public.online_resolve(g.id, coalesce((
      select case when count(*) filter (where vote) > count(*) filter (where not vote) then true
                  when count(*) filter (where not vote) > count(*) filter (where vote) then false end
        from public.online_guess_votes where guess_id = g.id), g.auto_correct));
  end loop;
  -- tempo da vez esgotado (com palpite pendente, espera a conferência)
  -- sala travada sem vez, mas ainda tem quem não acertou: retoma
  update public.rooms set turn_participant_id = public.online_next(id)
   where id = p_room and play_mode = 'online' and status = 'playing' and turn_participant_id is null
     and public.online_next(id) is not null;
  perform public.online_advance(p_room) from public.rooms
   where id = p_room and play_mode = 'online' and status = 'playing' and turn_participant_id is not null
     and turn_seconds > 0
     and turn_started_at + make_interval(secs => turn_seconds) < now()
     and not exists (select 1 from public.online_guesses x where x.room_id = p_room and x.status = 'pending');
end;
$$;

create or replace function public.player_online_pass(p_participant uuid, p_secret text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.participants; r public.rooms;
begin
  me := public.online_me(p_participant, p_secret);
  perform public.online_tick(me.room_id);
  select * into r from public.rooms where id = me.room_id for update;
  if r.play_mode <> 'online' or r.status <> 'playing' then raise exception 'A partida online não está em andamento' using errcode = '55000'; end if;
  if r.turn_participant_id is distinct from me.id then raise exception 'Não é a sua vez' using errcode = '42501'; end if;
  if exists (select 1 from public.online_guesses where room_id = r.id and status = 'pending') then
    raise exception 'Aguarde a conferência do palpite' using errcode = '55000';
  end if;
  perform public.online_advance(r.id);
end;
$$;

revoke execute on function public.online_next(uuid), public.online_advance(uuid), public.online_resolve(uuid, boolean),
  public.online_tick(uuid), public.player_online_pass(uuid, text) from public, anon, authenticated;
grant execute on function public.player_online_pass(uuid, text) to service_role;
