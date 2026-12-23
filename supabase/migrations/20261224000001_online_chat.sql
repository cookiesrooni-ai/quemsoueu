-- =====================================================================
-- QUEM SOU EU? — Migração 7: modo Online em formato de conversa
--   * online_state ganha 'feed' (perguntas, palpites e acertos da partida)
--     — a pergunta de OUTRO traz só a MINHA resposta; a minha traz quem
--     respondeu o quê. O próprio personagem continua fora (salvo acerto).
--   * tempo da vez pode ser 0 = sem limite
-- Só acrescenta: a versão anterior do site continua funcionando com ela.
-- =====================================================================

alter table public.rooms drop constraint if exists rooms_turn_seconds_chk;
alter table public.rooms add constraint rooms_turn_seconds_chk check (turn_seconds = 0 or turn_seconds between 20 and 600);

create or replace function public.online_state(p_room uuid, p_me uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms; q public.online_questions; g public.online_guesses; n_others int; v jsonb;
begin
  select * into r from public.rooms where id = p_room;
  select * into q from public.online_questions where room_id = p_room and turn_seq = r.turn_seq order by created_at desc limit 1;
  -- palpite da vez atual, pendente, ou resolvido há menos de 1 minuto
  select * into g from public.online_guesses
   where room_id = p_room and round = r.round
     and (turn_seq = r.turn_seq or status = 'pending' or resolved_at > now() - interval '60 seconds')
   order by (status = 'pending') desc, coalesce(resolved_at, created_at) desc limit 1;

  v := jsonb_build_object(
    'turn_started_at', r.turn_started_at,
    'turn_ends_at', case when r.turn_seconds > 0 then r.turn_started_at + make_interval(secs => r.turn_seconds) end,
    'server_now', now(),
    'action_done', (r.turn_participant_id = p_me) and (q.id is not null or exists (
        select 1 from public.online_guesses x where x.room_id = p_room and x.turn_seq = r.turn_seq)),
    'question', case when q.id is null then null else jsonb_build_object(
        'id', q.id, 'text', q.text, 'asker_id', q.participant_id,
        'my_answer', case when q.participant_id <> p_me then
            (select answer from public.online_answers where question_id = q.id and participant_id = p_me) end,
        -- resultado: SÓ para quem perguntou
        'results', case when q.participant_id = p_me then (
            select jsonb_build_object('s', count(*) filter (where answer = 's'), 'n', count(*) filter (where answer = 'n'),
                                      't', count(*) filter (where answer = 't'), 'answered', count(*),
                                      'total', (select count(*) from public.participants where room_id = p_room and id <> p_me))
              from public.online_answers where question_id = q.id) end
      ) end,
    'guess', case when g.id is null then null else jsonb_build_object(
        'id', g.id, 'text', g.text, 'asker_id', g.participant_id,
        'asker_name', (select name from public.participants where id = g.participant_id),
        'status', g.status,
        -- conferência do jogo e personagem: só para os OUTROS (que já veem o personagem);
        -- para quem palpitou, o personagem só depois de confirmado o acerto
        'auto_correct', case when g.participant_id <> p_me then g.auto_correct end,
        'character', case when g.participant_id <> p_me or g.status = 'correct'
                          then (select name from public.characters where id = g.character_id) end,
        'my_vote', case when g.participant_id <> p_me then
            (select vote from public.online_guess_votes where guess_id = g.id and participant_id = p_me) end,
        'votes', (select count(*) from public.online_guess_votes where guess_id = g.id),
        'voters', (select count(*) from public.participants
                    where room_id = p_room and id <> g.participant_id and claimed_at is not null and not link_revoked)
      ) end,
    -- conversa da partida (perguntas, palpites e acertos), em ordem.
    -- Pergunta de OUTRO: só a minha resposta e quantos responderam.
    -- Pergunta MINHA: contagem e quem respondeu o quê.
    'feed', coalesce((
      select jsonb_agg(f order by f->>'at') from (
        select * from (
          select jsonb_build_object('k', 'q', 'id', x.id, 'by', x.participant_id, 'text', x.text, 'at', x.created_at,
                   'turn', x.turn_seq = r.turn_seq,
                   'answered', (select count(*) from public.online_answers a where a.question_id = x.id),
                   'total', (select count(*) from public.participants p where p.room_id = p_room and p.id <> x.participant_id),
                   'my_answer', case when x.participant_id <> p_me then
                       (select a.answer from public.online_answers a where a.question_id = x.id and a.participant_id = p_me) end,
                   's', case when x.participant_id = p_me then (select count(*) from public.online_answers a where a.question_id = x.id and a.answer = 's') end,
                   'n', case when x.participant_id = p_me then (select count(*) from public.online_answers a where a.question_id = x.id and a.answer = 'n') end,
                   't', case when x.participant_id = p_me then (select count(*) from public.online_answers a where a.question_id = x.id and a.answer = 't') end,
                   'who', case when x.participant_id = p_me then (
                       select jsonb_agg(jsonb_build_object('name', p.name, 'a', a.answer) order by p.position)
                         from public.online_answers a join public.participants p on p.id = a.participant_id
                        where a.question_id = x.id) end) f, x.created_at
            from public.online_questions x where x.room_id = p_room and x.round = r.round
          union all
          select jsonb_build_object('k', 'g', 'id', x.id, 'by', x.participant_id, 'text', x.text, 'at', x.created_at,
                   'status', x.status,
                   'character', case when x.participant_id <> p_me or x.status = 'correct'
                                     then (select c.name from public.characters c where c.id = x.character_id) end), x.created_at
            from public.online_guesses x where x.room_id = p_room and x.round = r.round
          union all
          select jsonb_build_object('k', 'w', 'id', w.id, 'by', w.participant_id, 'at', w.created_at,
                   'name', (select p.name from public.participants p where p.id = w.participant_id),
                   'place', w.place, 'points', w.points,
                   'character', (select c.name from public.characters c where c.id = w.character_id)), w.created_at
            from public.room_wins w where w.room_id = p_room and w.round = r.round
        ) z order by created_at desc limit 120
      ) t), '[]'::jsonb),
    -- histórico do PRÓPRIO jogador nesta partida
    'history', coalesce((
      select jsonb_agg(h order by h->>'at') from (
        select jsonb_build_object('kind', 'q', 'text', x.text, 'at', x.created_at,
                 's', (select count(*) from public.online_answers a where a.question_id = x.id and a.answer = 's'),
                 'n', (select count(*) from public.online_answers a where a.question_id = x.id and a.answer = 'n'),
                 't', (select count(*) from public.online_answers a where a.question_id = x.id and a.answer = 't')) h
          from public.online_questions x where x.room_id = p_room and x.round = r.round and x.participant_id = p_me
        union all
        select jsonb_build_object('kind', 'g', 'text', x.text, 'at', x.created_at, 'status', x.status)
          from public.online_guesses x where x.room_id = p_room and x.round = r.round and x.participant_id = p_me
      ) t), '[]'::jsonb)
  );
  return v;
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
  update public.rooms set turn_participant_id = public.online_next(id)
   where id = p_room and play_mode = 'online' and status = 'playing' and turn_participant_id is not null
     and turn_seconds > 0
     and turn_started_at + make_interval(secs => turn_seconds) < now()
     and not exists (select 1 from public.online_guesses x where x.room_id = p_room and x.status = 'pending');
end;
$$;

create or replace function public.admin_set_play_mode(p_room uuid, p_mode text, p_turn_seconds int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms;
begin
  r := public.assert_room_owner(p_room);
  if p_mode not in ('offline', 'online') then raise exception 'Modo inválido' using errcode = '22023'; end if;
  if r.status = 'playing' and p_mode <> r.play_mode then
    raise exception 'Para trocar o modo, reinicie a partida' using errcode = '55000';
  end if;
  update public.rooms set play_mode = p_mode,
         turn_seconds = case when p_turn_seconds = 0 then 0 else least(greatest(coalesce(p_turn_seconds, 90), 20), 600) end
   where id = p_room;
end;
$$;

revoke execute on function public.online_state(uuid, uuid), public.online_tick(uuid),
  public.admin_set_play_mode(uuid, text, int) from public, anon, authenticated;
grant execute on function public.admin_set_play_mode(uuid, text, int) to authenticated;
