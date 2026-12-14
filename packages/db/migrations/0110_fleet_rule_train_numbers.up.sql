ALTER TABLE fleet_rule ADD COLUMN train_numbers text[] NOT NULL DEFAULT '{}';

ALTER TABLE fleet_rule ADD CONSTRAINT fleet_rule_train_numbers_on_lines CHECK (
  scope = 'line' OR cardinality(train_numbers) = 0
);

COMMENT ON COLUMN fleet_rule.train_numbers IS
  'Train numbers a line rule is limited to when one line key names several lines of the operator; '
  'empty for every train of the line. Digits without leading zeros, as the resolver keys them.';
