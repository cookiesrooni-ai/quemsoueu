#!/usr/bin/env bash
# Recria o banco local de testes (Postgres 16 local) emulando o Supabase.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${TEST_DB:-qse}"
export PGPASSWORD=postgres
psql -q -h 127.0.0.1 -U postgres -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB"
psql -q -h 127.0.0.1 -U postgres -d "$DB" -v ON_ERROR_STOP=1 \
  -f test/supabase-emulation.sql \
  -f supabase/migrations/20261204000001_schema.sql \
  -f supabase/migrations/20261208000001_turns_redraw_photos.sql \
  -f supabase/migrations/20261222000001_notes_reset.sql \
  -f supabase/migrations/20261222000002_scores.sql \
  -f supabase/migrations/20261223000001_online_mode.sql \
  -f supabase/migrations/20261224000001_online_chat.sql \
  -f supabase/migrations/20261224000002_online_last_player.sql \
  -f supabase/migrations/20261224000003_online_wait_answer.sql \
  -f supabase/seed.sql 2>&1 | grep -v NOTICE || true
echo "banco $DB pronto"
