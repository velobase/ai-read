ALTER TABLE outreach_delivery ADD COLUMN priority text NOT NULL DEFAULT 'p0' CHECK(priority IN ('p0','p1','p2'));
CREATE INDEX outreach_regular ON outreach_delivery(user_id,created_at DESC) WHERE priority='p2' AND NOT is_test;
CREATE INDEX outreach_activity ON outreach_event(user_id,created_at DESC);
-- Keep the user's existing campaign rules when adding account-level controls.
UPDATE outreach_config SET config = config || '{"policy":{"p1QuietStart":"23:00","p1QuietEnd":"08:30","p1CooldownHours":24,"firstWeekLimit":4,"weeklyEmailLimit":2,"slowAfter":4,"pauseAfter":7,"pauseDays":21,"noRepeat":true,"allDevices":false}}'::jsonb WHERE NOT config ? 'policy';
