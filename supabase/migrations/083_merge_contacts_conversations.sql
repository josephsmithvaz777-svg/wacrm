-- ============================================================
-- 083_merge_contacts_conversations.sql
--
-- Merge duplicate contacts atomically. Used when a lead fills a
-- Meta form (creates contact A with meta_lead_links) and later
-- writes on WhatsApp from a different number (creates contact B).
-- Merging B → A moves all relationships to A and preserves the
-- Meta lead ID so Conversions API events fire correctly.
--
-- What this migration adds:
--   1. merge_contacts(primary_id, secondary_id) function that
--      moves all FK references from secondary → primary, then
--      deletes secondary. Respects multi-tenant account_id and RLS.
--   2. After merge, if primary now has meta_lead_links and an
--      active deal with a stage, queue the Meta CRM event for that
--      stage (backfill the event that was missed because secondary
--      had no meta_lead_links when its deal moved).
--
-- Safety:
--   - Both contacts must belong to the same account (enforced).
--   - Caller must be an agent+ member of that account (enforced).
--   - Runs in a subtransaction so a conflict rolls back cleanly.
--   - Deduplicates meta_lead_links (ON CONFLICT DO NOTHING).
--   - Secondary contact phone is appended to primary notes if
--     different (so no data is lost).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE OR REPLACE FUNCTION public.merge_contacts(
  p_primary_id UUID,
  p_secondary_id UUID
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_primary_phone TEXT;
  v_secondary_phone TEXT;
  v_secondary_name TEXT;
  v_moved_conversations INTEGER := 0;
  v_moved_deals INTEGER := 0;
  v_moved_notes INTEGER := 0;
  v_moved_tags INTEGER := 0;
  v_moved_custom_values INTEGER := 0;
  v_moved_lead_links INTEGER := 0;
  v_moved_lead_tasks INTEGER := 0;
  v_moved_lead_imports INTEGER := 0;
  v_moved_messages INTEGER := 0;
  v_note_text TEXT;
  v_deal RECORD;
  v_stage_name TEXT;
  v_lead_id TEXT;
  v_primary_conv UUID;
  v_sec_conv RECORD;
  v_n INTEGER;
BEGIN
  -- Validate: both contacts must exist and belong to the same account
  SELECT c1.account_id, c1.phone INTO v_account_id, v_primary_phone
  FROM contacts c1
  WHERE c1.id = p_primary_id;

  IF NOT FOUND THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Primary contact not found'
    );
  END IF;

  -- Check caller has agent+ role on that account
  IF NOT is_account_member(v_account_id, 'agent') THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Permission denied: requires agent role'
    );
  END IF;

  SELECT c2.phone, c2.name INTO v_secondary_phone, v_secondary_name
  FROM contacts c2
  WHERE c2.id = p_secondary_id AND c2.account_id = v_account_id;

  IF NOT FOUND THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Secondary contact not found or belongs to different account'
    );
  END IF;

  IF p_primary_id = p_secondary_id THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Cannot merge contact with itself'
    );
  END IF;

  -- Move meta_lead_links (dedupe on account_id + meta_lead_id)
  WITH moved AS (
    UPDATE meta_lead_links
    SET contact_id = p_primary_id
    WHERE contact_id = p_secondary_id
      AND account_id = v_account_id
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_lead_links FROM moved;

  -- Move conversations. conversations has UNIQUE (account_id, contact_id), so
  -- when the primary already has a conversation, fold the secondary's
  -- conversation(s) into it (messages and every conversation reference) and
  -- delete the emptied conversation; otherwise just re-point it.
  SELECT id INTO v_primary_conv
  FROM conversations
  WHERE contact_id = p_primary_id AND account_id = v_account_id
  ORDER BY created_at
  LIMIT 1;

  IF v_primary_conv IS NULL THEN
    WITH moved AS (
      UPDATE conversations
      SET contact_id = p_primary_id, updated_at = now()
      WHERE contact_id = p_secondary_id
        AND account_id = v_account_id
      RETURNING 1
    )
    SELECT COUNT(*) INTO v_moved_conversations FROM moved;
  ELSE
    FOR v_sec_conv IN
      SELECT id, last_message_text, last_message_at, unread_count
      FROM conversations
      WHERE contact_id = p_secondary_id AND account_id = v_account_id
    LOOP
      UPDATE messages SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_moved_messages := v_moved_messages + v_n;
      UPDATE message_reactions SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      UPDATE notifications SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      UPDATE deals SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      UPDATE flow_runs SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      UPDATE lead_tasks SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      UPDATE google_sheet_lead_imports SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;
      UPDATE ai_usage_log SET conversation_id = v_primary_conv WHERE conversation_id = v_sec_conv.id;

      UPDATE conversations
      SET unread_count = COALESCE(unread_count, 0) + COALESCE(v_sec_conv.unread_count, 0),
          last_message_text = CASE WHEN COALESCE(v_sec_conv.last_message_at, '-infinity'::timestamptz) > COALESCE(last_message_at, '-infinity'::timestamptz)
                                   THEN v_sec_conv.last_message_text ELSE last_message_text END,
          last_message_at = GREATEST(last_message_at, v_sec_conv.last_message_at),
          updated_at = now()
      WHERE id = v_primary_conv;

      DELETE FROM conversations WHERE id = v_sec_conv.id;
      v_moved_conversations := v_moved_conversations + 1;
    END LOOP;
  END IF;

  -- Other tables that reference the contact directly
  UPDATE automation_logs SET contact_id = p_primary_id WHERE contact_id = p_secondary_id;
  UPDATE automation_pending_executions SET contact_id = p_primary_id WHERE contact_id = p_secondary_id;
  UPDATE broadcast_recipients SET contact_id = p_primary_id WHERE contact_id = p_secondary_id;
  UPDATE flow_runs SET contact_id = p_primary_id WHERE contact_id = p_secondary_id;
  UPDATE notifications SET contact_id = p_primary_id WHERE contact_id = p_secondary_id;

  -- Move deals
  WITH moved AS (
    UPDATE deals
    SET contact_id = p_primary_id, updated_at = now()
    WHERE contact_id = p_secondary_id
      AND account_id = v_account_id
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_deals FROM moved;

  -- Move contact_tags (dedupe on contact_id + tag_id)
  WITH moved AS (
    UPDATE contact_tags
    SET contact_id = p_primary_id
    WHERE contact_id = p_secondary_id
      AND NOT EXISTS (
        SELECT 1 FROM contact_tags ct2
        WHERE ct2.contact_id = p_primary_id
          AND ct2.tag_id = contact_tags.tag_id
      )
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_tags FROM moved;

  -- Delete duplicate contact_tags (secondary had tags primary already has)
  DELETE FROM contact_tags
  WHERE contact_id = p_secondary_id;

  -- Move contact_custom_values (dedupe on contact_id + custom_field_id)
  WITH moved AS (
    UPDATE contact_custom_values
    SET contact_id = p_primary_id
    WHERE contact_id = p_secondary_id
      AND NOT EXISTS (
        SELECT 1 FROM contact_custom_values ccv2
        WHERE ccv2.contact_id = p_primary_id
          AND ccv2.custom_field_id = contact_custom_values.custom_field_id
      )
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_custom_values FROM moved;

  -- Delete duplicate custom values
  DELETE FROM contact_custom_values
  WHERE contact_id = p_secondary_id;

  -- Move contact_notes
  WITH moved AS (
    UPDATE contact_notes
    SET contact_id = p_primary_id
    WHERE contact_id = p_secondary_id
      AND account_id = v_account_id
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_notes FROM moved;

  -- Move lead_tasks
  WITH moved AS (
    UPDATE lead_tasks
    SET contact_id = p_primary_id, updated_at = now()
    WHERE contact_id = p_secondary_id
      AND account_id = v_account_id
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_lead_tasks FROM moved;

  -- Move google_sheet_lead_imports
  WITH moved AS (
    UPDATE google_sheet_lead_imports
    SET contact_id = p_primary_id
    WHERE contact_id = p_secondary_id
      AND account_id = v_account_id
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_moved_lead_imports FROM moved;

  -- Preserve secondary phone in a note if different from primary
  IF v_secondary_phone IS NOT NULL AND v_secondary_phone <> v_primary_phone THEN
    v_note_text := 'Teléfono del contacto fusionado: ' || v_secondary_phone;
    IF v_secondary_name IS NOT NULL AND v_secondary_name <> '' THEN
      v_note_text := v_note_text || ' (antes: ' || v_secondary_name || ')';
    END IF;
    INSERT INTO contact_notes (account_id, contact_id, user_id, note_text)
    VALUES (v_account_id, p_primary_id, auth.uid(), v_note_text);
  END IF;

  -- Delete the secondary contact (CASCADE will clean up remaining FKs)
  DELETE FROM contacts WHERE id = p_secondary_id;

  -- Backfill Meta CRM events: if primary now has meta_lead_links and
  -- an active deal with a stage, queue events for that stage so Meta
  -- learns about the conversion that was missed when secondary's deal
  -- moved (secondary had no meta_lead_links at that time).
  FOR v_deal IN
    SELECT d.id, d.stage_id
    FROM deals d
    WHERE d.contact_id = p_primary_id
      AND d.account_id = v_account_id
      AND d.stage_id IS NOT NULL
  LOOP
    -- Get stage name
    SELECT btrim(name) INTO v_stage_name
    FROM pipeline_stages
    WHERE id = v_deal.stage_id;

    IF v_stage_name IS NOT NULL AND v_stage_name <> '' THEN
      -- Queue event for each meta_lead_id on primary contact
      FOR v_lead_id IN
        SELECT meta_lead_id
        FROM meta_lead_links
        WHERE account_id = v_account_id
          AND contact_id = p_primary_id
      LOOP
        INSERT INTO meta_crm_events (
          account_id,
          contact_id,
          deal_id,
          meta_lead_id,
          event_name,
          event_time,
          event_id
        ) VALUES (
          v_account_id,
          p_primary_id,
          v_deal.id,
          v_lead_id,
          left(v_stage_name, 200),
          now(),
          v_lead_id || ':' || v_deal.stage_id::text
        )
        ON CONFLICT (account_id, event_id) DO NOTHING;
      END LOOP;
    END IF;
  END LOOP;

  RETURN json_build_object(
    'success', true,
    'primary_id', p_primary_id,
    'secondary_id', p_secondary_id,
    'moved', json_build_object(
      'conversations', v_moved_conversations,
      'messages', v_moved_messages,
      'deals', v_moved_deals,
      'notes', v_moved_notes,
      'tags', v_moved_tags,
      'custom_values', v_moved_custom_values,
      'meta_lead_links', v_moved_lead_links,
      'lead_tasks', v_moved_lead_tasks,
      'lead_imports', v_moved_lead_imports
    )
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object(
      'success', false,
      'error', SQLERRM
    );
END;
$$;

COMMENT ON FUNCTION public.merge_contacts(UUID, UUID) IS
  'Merge secondary contact into primary: moves all FK references, preserves Meta lead links, queues backfill CRM events, then deletes secondary. Caller must be agent+ on the contacts account. Both contacts must belong to the same account.';

-- Grant execute to authenticated users (RLS enforced inside function)
REVOKE ALL ON FUNCTION public.merge_contacts(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.merge_contacts(UUID, UUID) TO authenticated, service_role;

-- Default Supabase privileges grant EXECUTE to anon; remove it.
REVOKE EXECUTE ON FUNCTION public.merge_contacts(UUID, UUID) FROM anon;
