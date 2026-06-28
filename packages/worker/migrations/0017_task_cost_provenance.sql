-- Keep owner-reported, estimated, and provider-reported spend distinguishable.
-- Detailed line items retain token counts and the exact pricing-table version
-- used without pretending that an estimate is a provider invoice.
ALTER TABLE tasks ADD COLUMN cost_source TEXT
  CHECK (
    cost_source IS NULL
    OR cost_source IN ('manual', 'estimated', 'provider_reported', 'mixed')
  );

ALTER TABLE tasks ADD COLUMN cost_breakdown TEXT
  CHECK (
    cost_breakdown IS NULL
    OR (
      json_valid(cost_breakdown)
      AND json_type(cost_breakdown) = 'array'
      AND json_array_length(cost_breakdown) <= 100
    )
  );
