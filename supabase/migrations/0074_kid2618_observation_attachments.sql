-- KID-2618: observations can carry attached photos, videos or files.
-- Additive, nullable: legacy rows keep NULL and render no attachment block.
ALTER TABLE learning_observation ADD COLUMN IF NOT EXISTS attachments TEXT;
