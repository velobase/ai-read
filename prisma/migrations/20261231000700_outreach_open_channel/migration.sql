-- Attribute each engagement to the first channel the reader opened.
ALTER TABLE outreach_delivery ADD COLUMN opened_channel text
 CHECK (opened_channel IN ('push','inbox','email'));
