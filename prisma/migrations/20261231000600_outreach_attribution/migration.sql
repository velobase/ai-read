ALTER TABLE outreach_delivery ADD COLUMN locale text NOT NULL DEFAULT 'en',
 ADD COLUMN attribution_hours int NOT NULL DEFAULT 72;
CREATE INDEX outreach_opened ON outreach_delivery(user_id,opened_at DESC) WHERE opened_at IS NOT NULL AND NOT is_test;
CREATE INDEX outreach_campaign_user ON outreach_delivery(user_id,campaign_id,created_at DESC);
CREATE INDEX outreach_event_conversions ON outreach_event(created_at,user_id) WHERE kind IN ('read','story','purchase','subscription','renewal');
