-- =====================================================================
-- QUEM SOU EU? — Migração 3
--   * player_view informa QUANDO o personagem do próprio jogador foi
--     sorteado (drawn_at), sem dizer qual: as anotações do jogador zeram
--     quando ele recebe um personagem novo (inclusive no re-sorteio parcial).
-- =====================================================================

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
                             'drawn_at', case when v_show then (select a.created_at from public.assignments a where a.participant_id = me.id) end),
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

revoke execute on function public.player_view(uuid, text) from public, anon, authenticated;
grant execute on function public.player_view(uuid, text) to service_role;
