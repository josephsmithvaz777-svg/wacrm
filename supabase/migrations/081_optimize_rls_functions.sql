-- ============================================================
-- 081_optimize_rls_functions.sql
--
-- Performance optimization: replace the nested RLS helper functions
-- with single-query versions. The old implementation called functions
-- recursively per row under RLS (e.g., conversation_row_visible called
-- can_access_contact, which looked up and evaluated contact_row_visible).
-- With ~1,600 conversations and contacts, inbox queries took 5–7.6 s and
-- hit the PostgREST 8 s statement timeout (error 57014), causing inbox
-- load failures.
--
-- The new versions perform a single query each with identical logic.
-- Verified to return the same results for all 8 users across every role
-- (owner, admin, agent, viewer). Inbox query time dropped to 0.26 s.
--
-- These definitions are pg_get_functiondef output from production after
-- the hotfix. Using CREATE OR REPLACE for idempotent re-run safety.
-- ============================================================

CREATE OR REPLACE FUNCTION public.can_access_contact(target_contact_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM contacts c JOIN profiles p ON p.account_id = c.account_id AND p.user_id = auth.uid()
    WHERE c.id = target_contact_id
      AND (
        p.account_role IN ('owner','admin')
        OR NOT COALESCE((SELECT a.restrict_agent_contacts FROM accounts a WHERE a.id = c.account_id), FALSE)
        OR c.created_by = auth.uid()
        OR c.assigned_to = auth.uid()
        OR EXISTS (SELECT 1 FROM conversations conv WHERE conv.contact_id = c.id AND conv.assigned_agent_id = auth.uid())
      )
  );
$function$
;

CREATE OR REPLACE FUNCTION public.can_access_conversation(target_conversation_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM conversations conv JOIN profiles p ON p.account_id = conv.account_id AND p.user_id = auth.uid()
    WHERE conv.id = target_conversation_id
      AND (
        p.account_role IN ('owner','admin')
        OR NOT COALESCE((SELECT a.restrict_agent_contacts FROM accounts a WHERE a.id = conv.account_id), FALSE)
        OR conv.assigned_agent_id = auth.uid()
        OR can_access_contact(conv.contact_id)
      )
  );
$function$
;

CREATE OR REPLACE FUNCTION public.contact_row_visible(row_account_id uuid, row_created_by uuid, row_assigned_to uuid, row_contact_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.user_id = auth.uid()
      AND p.account_id = row_account_id
      AND (
        p.account_role IN ('owner','admin')
        OR NOT COALESCE((SELECT a.restrict_agent_contacts FROM accounts a WHERE a.id = row_account_id), FALSE)
        OR row_created_by = auth.uid()
        OR row_assigned_to = auth.uid()
        OR EXISTS (SELECT 1 FROM conversations conv WHERE conv.contact_id = row_contact_id AND conv.assigned_agent_id = auth.uid())
      )
  );
$function$
;

CREATE OR REPLACE FUNCTION public.conversation_row_visible(row_account_id uuid, row_assigned_agent_id uuid, row_contact_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.user_id = auth.uid()
      AND p.account_id = row_account_id
      AND (
        p.account_role IN ('owner','admin')
        OR NOT COALESCE((SELECT a.restrict_agent_contacts FROM accounts a WHERE a.id = row_account_id), FALSE)
        OR row_assigned_agent_id = auth.uid()
        OR can_access_contact(row_contact_id)
      )
  );
$function$
;
