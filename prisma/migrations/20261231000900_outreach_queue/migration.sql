-- BullMQ holds only wake-up IDs. A failed publish or lost Redis instance can be
-- reconstructed from the outbox without replaying a completed channel.
ALTER TABLE outreach_job ADD COLUMN dispatch_after timestamptz NOT NULL DEFAULT now();
ALTER TABLE outreach_delivery ADD COLUMN dispatch_after timestamptz NOT NULL DEFAULT now();
CREATE INDEX outreach_job_dispatch ON outreach_job(dispatch_after,due_at) WHERE state='pending';
CREATE INDEX outreach_delivery_dispatch ON outreach_delivery(dispatch_after,due_at) WHERE status='queued';
