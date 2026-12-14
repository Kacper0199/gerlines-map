ALTER TABLE fleet_rule DROP CONSTRAINT IF EXISTS fleet_rule_train_numbers_on_lines;
ALTER TABLE fleet_rule DROP COLUMN IF EXISTS train_numbers;
