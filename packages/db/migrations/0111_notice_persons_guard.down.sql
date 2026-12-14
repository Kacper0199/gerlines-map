-- Drops the guards. What this reopens: the database again stores a notice with a neutral code or HIM category
-- outside the neutral kind (as a notice parser of an older build writes it; the two views still hide such a row),
-- cause_map rows can again be changed, removed or replaced by a version that sends a neutral value to a harmless
-- cause, and the neutral cause code can again be changed. No stored row is touched.
DROP TRIGGER cause_code_neutral_fixed_truncate ON cause_code;
DROP TRIGGER cause_code_neutral_fixed ON cause_code;
DROP FUNCTION cause_code_neutral_fixed();
DROP TRIGGER cause_map_only_stricter_truncate ON cause_map;
DROP TRIGGER cause_map_only_stricter ON cause_map;
DROP FUNCTION cause_map_only_stricter();
DROP TRIGGER notice_persons_guard ON train_notice;
DROP FUNCTION notice_persons_guard();
DROP FUNCTION notice_source_persons(text, smallint, text);
