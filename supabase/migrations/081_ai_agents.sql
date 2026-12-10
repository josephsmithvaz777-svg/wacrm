-- ============================================================
-- 081_ai_agents.sql — switchable AI agents on the same API key
--
-- The provider key, model, and WhatsApp send stay on `ai_configs`.
-- This table stores extra profiles the workspace can turn on one at
-- a time. No enabled row means the original assistant (system_prompt
-- on ai_configs) is the one replying.
--
-- `conversations.ai_agent_id` + `ai_step_index` remember where a sales
-- script left off. A mismatch with the enabled agent restarts at
-- step 0.
-- ============================================================

CREATE TABLE IF NOT EXISTS ai_agents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('sales')),
  enabled       boolean NOT NULL DEFAULT false,
  instructions  text NOT NULL DEFAULT '',
  steps         jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_agents_account_id_idx
  ON ai_agents (account_id);

-- One profile talks to customers at a time. The assistant is the
-- fallback when every row is disabled, so it does not need a row.
CREATE UNIQUE INDEX IF NOT EXISTS ai_agents_one_enabled_per_account
  ON ai_agents (account_id)
  WHERE enabled;

-- One sales script per workspace. More profiles can be added later
-- by widening `kind`, not by stacking duplicate sales rows.
CREATE UNIQUE INDEX IF NOT EXISTS ai_agents_one_sales_per_account
  ON ai_agents (account_id)
  WHERE kind = 'sales';

ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_agents_select ON ai_agents;
CREATE POLICY ai_agents_select ON ai_agents
  FOR SELECT TO authenticated
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS ai_agents_insert ON ai_agents;
CREATE POLICY ai_agents_insert ON ai_agents
  FOR INSERT TO authenticated
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_agents_update ON ai_agents;
CREATE POLICY ai_agents_update ON ai_agents
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_agents_delete ON ai_agents;
CREATE POLICY ai_agents_delete ON ai_agents
  FOR DELETE TO authenticated
  USING (is_account_member(account_id, 'admin'));

CREATE OR REPLACE FUNCTION public.update_ai_agents_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ai_agents_updated_at ON ai_agents;
CREATE TRIGGER ai_agents_updated_at
  BEFORE UPDATE ON ai_agents
  FOR EACH ROW
  EXECUTE FUNCTION public.update_ai_agents_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON ai_agents TO authenticated;
GRANT ALL ON ai_agents TO service_role;

-- Atomic switch. NULL turns every profile off so the original
-- assistant replies again. SECURITY INVOKER: RLS still applies.
CREATE OR REPLACE FUNCTION public.set_active_ai_agent(
  p_account_id uuid,
  p_agent_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_updated int;
BEGIN
  IF NOT public.is_account_member(p_account_id, 'admin') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  IF p_agent_id IS NULL THEN
    UPDATE ai_agents
    SET enabled = false
    WHERE account_id = p_account_id AND enabled;
    RETURN;
  END IF;

  UPDATE ai_agents
  SET enabled = false
  WHERE account_id = p_account_id AND id <> p_agent_id AND enabled;

  UPDATE ai_agents
  SET enabled = true
  WHERE account_id = p_account_id AND id = p_agent_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RAISE EXCEPTION 'agent not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_active_ai_agent(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_active_ai_agent(uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_active_ai_agent(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_active_ai_agent(uuid, uuid) TO service_role;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_agent_id uuid REFERENCES ai_agents(id) ON DELETE SET NULL;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_step_index integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS conversations_ai_agent_id_idx
  ON conversations (ai_agent_id)
  WHERE ai_agent_id IS NOT NULL;
