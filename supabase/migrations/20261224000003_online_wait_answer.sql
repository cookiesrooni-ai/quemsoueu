-- =====================================================================
-- QUEM SOU EU? — Migração 9: pergunta sem resposta segura a vez
--   Se o tempo acaba e ninguém respondeu a pergunta da vez, o relógio
--   recomeça e a vez continua com quem perguntou, até alguém responder
--   ou a pessoa tocar em "Passar a vez".
-- Só corrige uma função: a versão anterior do site continua funcionando.
-- =====================================================================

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
  -- tempo esgotado com pergunta da vez SEM nenhuma resposta: a vez não passa,
  -- o relógio recomeça (até alguém responder ou a pessoa passar a vez)
  update public.rooms r set turn_started_at = now()
   where r.id = p_room and r.play_mode = 'online' and r.status = 'playing' and r.turn_participant_id is not null
     and r.turn_seconds > 0
     and r.turn_started_at + make_interval(secs => r.turn_seconds) < now()
     and exists (select 1 from public.online_questions q
                  where q.room_id = r.id and q.turn_seq = r.turn_seq
                    and not exists (select 1 from public.online_answers a where a.question_id = q.id));
  perform public.online_advance(p_room) from public.rooms
   where id = p_room and play_mode = 'online' and status = 'playing' and turn_participant_id is not null
     and turn_seconds > 0
     and turn_started_at + make_interval(secs => turn_seconds) < now()
     and not exists (select 1 from public.online_guesses x where x.room_id = p_room and x.status = 'pending');
end;
$$;

revoke execute on function public.online_tick(uuid) from public, anon, authenticated;
