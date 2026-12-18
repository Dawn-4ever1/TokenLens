-- Null means no measurement. In particular, duration_ms is not decode time.
-- The next DSH scan fills historical rows by their existing device/event key.
ALTER TABLE usage_events ADD COLUMN decode_ms INTEGER;
ALTER TABLE usage_events ADD COLUMN decode_tokens INTEGER;
ALTER TABLE usage_events ADD COLUMN ttft_ms INTEGER;
ALTER TABLE usage_events ADD COLUMN tool_ms INTEGER;
