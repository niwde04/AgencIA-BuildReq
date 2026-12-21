BEGIN;
SET LOCAL lock_timeout='5s';

-- Solo el backend consulta las autorizaciones. Cada entorno empieza sin delegaciones.
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE IF NOT EXISTS private.foreign_cost_tag_creators (
  user_id integer PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.foreign_cost_tag_creators ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.foreign_cost_tag_creators FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON private.foreign_cost_tag_creators FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
