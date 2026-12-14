CREATE TABLE place_alias (
  alias_folded text NOT NULL,
  language text NOT NULL,
  target_kind text NOT NULL,
  target_id text NOT NULL,
  alias text NOT NULL,
  status text NOT NULL,
  ambiguity text,
  alias_rank smallint NOT NULL,
  source_item text NOT NULL,
  source_field text NOT NULL,
  source_text text NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  licence text NOT NULL,
  input_file text NOT NULL,
  input_sha256 text NOT NULL,
  release_date date NOT NULL,
  CONSTRAINT place_alias_pkey PRIMARY KEY (alias_folded, language, target_kind, target_id),
  CONSTRAINT place_alias_folded_form CHECK (
    alias_folded <> '' AND alias_folded = btrim(alias_folded) AND alias_folded = lower(alias_folded)
    AND alias_folded !~ '  '
  ),
  CONSTRAINT place_alias_alias_not_blank CHECK (btrim(alias) <> '' AND btrim(source_text) <> ''),
  CONSTRAINT place_alias_language_known CHECK (language IN ('de', 'en', 'pl', 'mul')),
  CONSTRAINT place_alias_target_rule CHECK (
    CASE target_kind
      WHEN 'town' THEN target_id ~ '^[0-9]{8}$'
      WHEN 'land' THEN target_id ~ '^DE-[A-Z]{2}$'
      WHEN 'region' THEN target_id ~ '^Q[1-9][0-9]*$'
      ELSE false
    END
  ),
  CONSTRAINT place_alias_status_rule CHECK (
    CASE status
      WHEN 'kept' THEN ambiguity IS NULL
      WHEN 'ambiguous' THEN ambiguity IS NOT NULL AND ambiguity IN ('names_another_place', 'shared')
      ELSE false
    END
  ),
  CONSTRAINT place_alias_rank_positive CHECK (alias_rank >= 1),
  CONSTRAINT place_alias_source_item_format CHECK (source_item ~ '^Q[1-9][0-9]*$'),
  CONSTRAINT place_alias_source_field_known CHECK (
    source_field IN ('label', 'alias', 'official_name', 'former_name')
  ),
  CONSTRAINT place_alias_licence_format CHECK (licence ~ '^[A-Za-z0-9][A-Za-z0-9.+-]*$'),
  CONSTRAINT place_alias_input_file_format CHECK (input_file ~ '^[a-z0-9-]+\.json$'),
  CONSTRAINT place_alias_input_sha256_hex CHECK (input_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX place_alias_target_idx ON place_alias (target_kind, target_id);
CREATE INDEX place_alias_source_item_idx ON place_alias (source_item);

COMMENT ON TABLE place_alias IS
  'Names of German towns (by municipality key), Länder (by ISO code) and regions (by Wikidata item) in German, '
  'English, Polish and Wikidata''s mul, folded as search folds them, each with the Wikidata item, the field it came '
  'from (label, alias, official name, former official name) and the pinned input file. status kept rows are used by search; ambiguous rows name another place '
  'or are shared by several items. Rebuilt from the pinned inputs by gerlines-catalog place-aliases (WP-13.5).';

CREATE TABLE place_region (
  region_id text PRIMARY KEY,
  name_de text NOT NULL,
  name_en text,
  name_pl text,
  land_code text NOT NULL REFERENCES land (land_code),
  county_ids text[] NOT NULL,
  municipality_ags text[] NOT NULL,
  extent text NOT NULL,
  source_id text NOT NULL REFERENCES source (source_id),
  licence text NOT NULL,
  input_file text NOT NULL,
  input_sha256 text NOT NULL,
  release_date date NOT NULL,
  CONSTRAINT place_region_id_format CHECK (region_id ~ '^Q[1-9][0-9]*$'),
  CONSTRAINT place_region_names_not_blank CHECK (
    btrim(name_de) <> '' AND (name_en IS NULL OR btrim(name_en) <> '')
    AND (name_pl IS NULL OR btrim(name_pl) <> '')
  ),
  CONSTRAINT place_region_land_german CHECK (land_code <> 'foreign'),
  CONSTRAINT place_region_members_present CHECK (cardinality(county_ids) + cardinality(municipality_ags) > 0),
  CONSTRAINT place_region_extent_rule CHECK (
    extent = 'member_units' OR (extent = 'county_name' AND cardinality(county_ids) = 1 AND cardinality(municipality_ags) = 0)
  ),
  CONSTRAINT place_region_county_ids_format CHECK (array_to_string(county_ids, ',') ~ '^([0-9]{5}(,[0-9]{5})*)?$'),
  CONSTRAINT place_region_ags_format CHECK (array_to_string(municipality_ags, ',') ~ '^([0-9]{8}(,[0-9]{8})*)?$'),
  CONSTRAINT place_region_licence_format CHECK (licence ~ '^[A-Za-z0-9][A-Za-z0-9.+-]*$'),
  CONSTRAINT place_region_input_file_format CHECK (input_file ~ '^[a-z0-9-]+\.json$'),
  CONSTRAINT place_region_input_sha256_hex CHECK (input_sha256 ~ '^[0-9a-f]{64}$')
);

COMMENT ON TABLE place_region IS
  'Regions people type whose extent is official units we hold: the members Wikidata lists (P150, extent member_units) '
  'or the one county whose warn cell carries the region''s name (extent county_name), as county keys and municipality '
  'keys that join area.county_id and area.ags. Other regions are left out. '
  'Rebuilt with place_alias (WP-13.5).';
