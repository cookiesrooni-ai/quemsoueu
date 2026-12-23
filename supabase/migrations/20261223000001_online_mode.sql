-- =====================================================================
-- QUEM SOU EU? — Migração 5: modo ONLINE
--   * rooms.play_mode: 'offline' (como sempre foi) ou 'online'
--   * online: vez controlada pelo servidor, com tempo (padrão 90 s); quem está
--     na vez faz UMA ação: pergunta (os outros respondem sim/não/talvez e só
--     quem perguntou vê o resultado) ou palpite (o jogo confere e a maioria
--     dos outros confirma; acerto vai para o placar)
--   * o próprio personagem continua NUNCA indo para o jogador, exceto depois
--     de um palpite confirmado como certo
-- =====================================================================

alter table public.rooms add column if not exists play_mode text not null default 'offline';
alter table public.rooms add column if not exists turn_seconds int not null default 90;
alter table public.rooms add column if not exists turn_started_at timestamptz;
alter table public.rooms add column if not exists turn_seq int not null default 0;
do $$ begin
  alter table public.rooms add constraint rooms_play_mode_chk check (play_mode in ('offline', 'online'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.rooms add constraint rooms_turn_seconds_chk check (turn_seconds between 20 and 600);
exception when duplicate_object then null; end $$;

-- toda troca de vez (host, jogador, tempo esgotado) reinicia o relógio
create or replace function public.rooms_turn_clock()
returns trigger language plpgsql as $$
begin
  if new.turn_participant_id is distinct from old.turn_participant_id or new.round is distinct from old.round then
    new.turn_started_at := now();
    new.turn_seq := old.turn_seq + 1;
  end if;
  return new;
end;
$$;
drop trigger if exists rooms_turn_clock on public.rooms;
create trigger rooms_turn_clock before update on public.rooms
  for each row execute function public.rooms_turn_clock();

create table if not exists public.online_questions (
  id             uuid primary key default gen_random_uuid(),
  room_id        uuid not null references public.rooms(id) on delete cascade,
  round          int  not null,
  turn_seq       int  not null,
  participant_id uuid not null references public.participants(id) on delete cascade,
  text           text not null check (length(text) between 1 and 140),
  created_at     timestamptz not null default clock_timestamp()
);
create table if not exists public.online_answers (
  question_id    uuid not null references public.online_questions(id) on delete cascade,
  participant_id uuid not null references public.participants(id) on delete cascade,
  answer         text not null check (answer in ('s', 'n', 't')),
  primary key (question_id, participant_id)
);
create table if not exists public.online_guesses (
  id             uuid primary key default gen_random_uuid(),
  room_id        uuid not null references public.rooms(id) on delete cascade,
  round          int  not null,
  turn_seq       int  not null,
  participant_id uuid not null references public.participants(id) on delete cascade,
  character_id   uuid references public.characters(id) on delete set null,
  text           text not null check (length(text) between 1 and 120),
  auto_correct   boolean not null,
  status         text not null default 'pending' check (status in ('pending', 'correct', 'wrong')),
  created_at     timestamptz not null default clock_timestamp(),
  resolved_at    timestamptz
);
create table if not exists public.online_guess_votes (
  guess_id       uuid not null references public.online_guesses(id) on delete cascade,
  participant_id uuid not null references public.participants(id) on delete cascade,
  vote           boolean not null,   -- true = "está certo"
  primary key (guess_id, participant_id)
);
create index if not exists online_q_room_idx on public.online_questions(room_id, round);
create index if not exists online_g_room_idx on public.online_guesses(room_id, round);
alter table public.online_questions   enable row level security;
alter table public.online_answers     enable row level security;
alter table public.online_guesses     enable row level security;
alter table public.online_guess_votes enable row level security;
revoke all on public.online_questions, public.online_answers, public.online_guesses, public.online_guess_votes
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Internas
-- ---------------------------------------------------------------------
-- sessão do participante (mesma regra de player_view)
create or replace function public.online_me(p_participant uuid, p_secret text)
returns public.participants
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.participants;
begin
  if p_participant is null or p_secret is null or length(p_secret) < 20 then
    raise exception 'Sessão inválida' using errcode = '28000';
  end if;
  select * into me from public.participants
   where id = p_participant and session_hash = public.sha256_hex(p_secret) and not link_revoked;
  if me.id is null then raise exception 'Sessão inválida' using errcode = '28000'; end if;
  return me;
end;
$$;

-- palpite confere com o nome? (acentos/maiúsculas ignorados; "Messi" = "Lionel Messi")
create or replace function public.guess_matches(p_guess text, p_name text)
returns boolean
language plpgsql stable set search_path = public, extensions, pg_temp as $$
declare g text; n text; gt text[]; nt text[];
begin
  g := trim(regexp_replace(public.norm_name(p_guess), '[^a-z0-9 ]', ' ', 'g'));
  n := trim(regexp_replace(public.norm_name(regexp_replace(p_name, '\(.*?\)', '', 'g')), '[^a-z0-9 ]', ' ', 'g'));
  g := regexp_replace(regexp_replace(g, '^(eu )?(sou|seria) (o |a |um |uma )?', ''), '\s+', ' ', 'g');
  n := regexp_replace(n, '\s+', ' ', 'g');
  if g = '' or n = '' then return false; end if;
  if replace(g, ' ', '') = replace(n, ' ', '') then return true; end if;
  gt := array(select w from unnest(string_to_array(g, ' ')) w where length(w) > 2 and w not in ('dos','das','del','der','van','von'));
  nt := array(select w from unnest(string_to_array(n, ' ')) w where length(w) > 2 and w not in ('dos','das','del','der','van','von'));
  if coalesce(array_length(gt, 1), 0) = 0 then return false; end if;
  -- todas as palavras do palpite estão no nome (ex.: "Messi", "Harry Potter")
  return gt <@ nt and (length(replace(g, ' ', '')) >= 4);
end;
$$;

-- próximo da vez no modo online: pula quem já acertou nesta partida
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
  return v;  -- null: ninguém mais para jogar
end;
$$;

-- resolve um palpite; acerto entra no placar e a vez segue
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
      update public.rooms set turn_participant_id = public.online_next(g.room_id) where id = g.room_id;
    end if;
  end if;
end;
$$;

-- confere votos: maioria dos outros jogadores decide; empate com todos votando = conferência do jogo
create or replace function public.online_check_votes(p_guess uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.online_guesses; n_others int; yes int; no int;
begin
  select * into g from public.online_guesses where id = p_guess;
  if g.id is null or g.status <> 'pending' then return; end if;
  select count(*) into n_others from public.participants
   where room_id = g.room_id and id <> g.participant_id and claimed_at is not null and not link_revoked;
  select count(*) filter (where vote), count(*) filter (where not vote) into yes, no
    from public.online_guess_votes where guess_id = p_guess;
  if n_others = 0 then perform public.online_resolve(p_guess, g.auto_correct);
  elsif yes >= n_others / 2 + 1 then perform public.online_resolve(p_guess, true);
  elsif no >= n_others / 2 + 1 then perform public.online_resolve(p_guess, false);
  elsif yes + no >= n_others then perform public.online_resolve(p_guess, g.auto_correct);
  end if;
end;
$$;

-- "relógio" preguiçoso: chamado a cada leitura dos jogadores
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
     and turn_started_at + make_interval(secs => turn_seconds) < now()
     and not exists (select 1 from public.online_guesses x where x.room_id = p_room and x.status = 'pending');
end;
$$;

-- estado online visto por UM jogador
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
    'turn_ends_at', r.turn_started_at + make_interval(secs => r.turn_seconds),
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

-- ---------------------------------------------------------------------
-- Ações dos jogadores (servidor, com a sessão do participante)
-- ---------------------------------------------------------------------
create or replace function public.online_my_turn(me public.participants)
returns public.rooms
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms;
begin
  perform public.online_tick(me.room_id);
  select * into r from public.rooms where id = me.room_id for update;
  if r.play_mode <> 'online' or r.status <> 'playing' then
    raise exception 'A partida online não está em andamento' using errcode = '55000';
  end if;
  if r.turn_participant_id is distinct from me.id then raise exception 'Não é a sua vez' using errcode = '42501'; end if;
  if exists (select 1 from public.online_questions where room_id = r.id and turn_seq = r.turn_seq)
     or exists (select 1 from public.online_guesses where room_id = r.id and turn_seq = r.turn_seq) then
    raise exception 'Você já fez sua jogada nesta vez' using errcode = '23505';
  end if;
  return r;
end;
$$;

create or replace function public.player_ask(p_participant uuid, p_secret text, p_text text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.participants; r public.rooms; t text := public.clean_name(p_text);
begin
  me := public.online_me(p_participant, p_secret);
  r := public.online_my_turn(me);
  if length(t) = 0 or length(t) > 140 then raise exception 'Escreva a pergunta (até 140 letras)' using errcode = '22023'; end if;
  insert into public.online_questions (room_id, round, turn_seq, participant_id, text) values (r.id, r.round, r.turn_seq, me.id, t);
end;
$$;

create or replace function public.player_guess(p_participant uuid, p_secret text, p_text text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.participants; r public.rooms; t text := public.clean_name(p_text); v_char uuid; v_id uuid;
begin
  me := public.online_me(p_participant, p_secret);
  r := public.online_my_turn(me);
  if length(t) = 0 or length(t) > 120 then raise exception 'Escreva o seu palpite' using errcode = '22023'; end if;
  select character_id into v_char from public.assignments where participant_id = me.id;
  if v_char is null then raise exception 'Você ainda não tem personagem' using errcode = '22023'; end if;
  insert into public.online_guesses (room_id, round, turn_seq, participant_id, character_id, text, auto_correct)
  values (r.id, r.round, r.turn_seq, me.id, v_char, t,
          public.guess_matches(t, (select name from public.characters where id = v_char)))
  returning id into v_id;
  perform public.online_check_votes(v_id);  -- ninguém para confirmar: vale a conferência do jogo
end;
$$;

create or replace function public.player_answer(p_participant uuid, p_secret text, p_question uuid, p_answer text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.participants; q public.online_questions; r public.rooms;
begin
  me := public.online_me(p_participant, p_secret);
  if p_answer not in ('s', 'n', 't') then raise exception 'Resposta inválida' using errcode = '22023'; end if;
  select * into q from public.online_questions where id = p_question and room_id = me.room_id;
  if q.id is null then raise exception 'Pergunta não encontrada' using errcode = 'P0002'; end if;
  if q.participant_id = me.id then raise exception 'Você não responde a própria pergunta' using errcode = '42501'; end if;
  select * into r from public.rooms where id = me.room_id;
  if r.status <> 'playing' or q.turn_seq <> r.turn_seq or q.round <> r.round then
    raise exception 'Essa pergunta já foi encerrada' using errcode = '55000';
  end if;
  insert into public.online_answers (question_id, participant_id, answer) values (q.id, me.id, p_answer)
  on conflict (question_id, participant_id) do update set answer = excluded.answer;
end;
$$;

create or replace function public.player_vote_guess(p_participant uuid, p_secret text, p_guess uuid, p_vote boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.participants; g public.online_guesses;
begin
  me := public.online_me(p_participant, p_secret);
  select * into g from public.online_guesses where id = p_guess and room_id = me.room_id;
  if g.id is null then raise exception 'Palpite não encontrado' using errcode = 'P0002'; end if;
  if g.participant_id = me.id then raise exception 'Você não confere o próprio palpite' using errcode = '42501'; end if;
  if g.status <> 'pending' or p_vote is null then raise exception 'Esse palpite já foi conferido' using errcode = '55000'; end if;
  insert into public.online_guess_votes (guess_id, participant_id, vote) values (g.id, me.id, p_vote)
  on conflict (guess_id, participant_id) do update set vote = excluded.vote;
  perform public.online_check_votes(g.id);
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
  update public.rooms set turn_participant_id = public.online_next(r.id) where id = r.id;
end;
$$;

-- ---------------------------------------------------------------------
-- Host
-- ---------------------------------------------------------------------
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
         turn_seconds = least(greatest(coalesce(p_turn_seconds, 90), 20), 600)
   where id = p_room;
end;
$$;

-- Painel: modo de jogo. Continua SEM personagens e SEM fotos.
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
      'play_mode', r.play_mode, 'turn_seconds', r.turn_seconds,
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

-- Jogador: estado online (a própria identidade continua fora, salvo acerto confirmado).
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
  perform public.online_tick(me.room_id);   -- modo online: vez com tempo esgotado passa sozinha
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
                               'play_mode', r.play_mode, 'turn_seconds', r.turn_seconds,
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
    'online', case when r.play_mode = 'online' and r.status = 'playing' then public.online_state(r.id, me.id) end,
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

revoke execute on function public.rooms_turn_clock(), public.online_me(uuid, text), public.guess_matches(text, text),
  public.online_next(uuid), public.online_resolve(uuid, boolean), public.online_check_votes(uuid), public.online_tick(uuid),
  public.online_state(uuid, uuid), public.online_my_turn(public.participants),
  public.player_ask(uuid, text, text), public.player_guess(uuid, text, text), public.player_answer(uuid, text, uuid, text),
  public.player_vote_guess(uuid, text, uuid, boolean), public.player_online_pass(uuid, text),
  public.admin_set_play_mode(uuid, text, int), public.admin_get_room(uuid), public.player_view(uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_set_play_mode(uuid, text, int), public.admin_get_room(uuid) to authenticated;
grant execute on function public.player_ask(uuid, text, text), public.player_guess(uuid, text, text),
  public.player_answer(uuid, text, uuid, text), public.player_vote_guess(uuid, text, uuid, boolean),
  public.player_online_pass(uuid, text), public.player_view(uuid, text) to service_role;
