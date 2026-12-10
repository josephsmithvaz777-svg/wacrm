-- ============================================================
-- 084_google_sheet_lead_source.sql
--
-- Add lead_source column to google_sheet_sources so TikTok
-- leads (and other non-Meta leads) don't create meta_lead_links
-- or trigger Meta Conversions API events.
--
-- Changes:
--   1. Add lead_source column ('meta' | 'tiktok' | 'other')
--      with default 'meta' so existing sources keep working.
--   2. Add index for filtering by lead source.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

DO $$ 
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' 
      AND table_name = 'google_sheet_sources' 
      AND column_name = 'lead_source'
  ) THEN
    ALTER TABLE google_sheet_sources 
    ADD COLUMN lead_source text NOT NULL DEFAULT 'meta' 
    CHECK (lead_source IN ('meta', 'tiktok', 'other'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS google_sheet_sources_lead_source_idx
  ON google_sheet_sources (account_id, lead_source)
  WHERE enabled = true;

COMMENT ON COLUMN google_sheet_sources.lead_source IS
  'Origin of leads: "meta" creates meta_lead_links and fires Meta CRM events; "tiktok" and "other" do not.';
