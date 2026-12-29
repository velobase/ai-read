BEGIN;
CREATE INDEX billing_hold_guest_ai_usage ON billing_hold(wallet, quota, created)
  WHERE quota LIKE 'guest-ai:%' AND state <> 'released';

-- Keep the live platform switches and prices, and record this change in the admin history.
SELECT pg_advisory_xact_lock(hashtext('bypage.billing.config'));
INSERT INTO billing_config(version,actor,reason,config)
SELECT version+1, 'system', '游客每天可免费使用 20 次 AI', jsonb_set(config, '{guestDaily}', '20'::jsonb)
FROM (SELECT version,config FROM billing_config ORDER BY version DESC LIMIT 1) latest
WHERE config->>'guestDaily' IS DISTINCT FROM '20';
COMMIT;
