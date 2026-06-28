-- Raw task logs and tool/event arguments are a separate privacy boundary from
-- task inputs and outputs. Keep them private by default for existing and new
-- agents until an owner explicitly opts into public event data.
ALTER TABLE agents ADD COLUMN hide_event_data INTEGER NOT NULL DEFAULT 1;
