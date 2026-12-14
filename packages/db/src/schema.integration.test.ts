import { randomBytes } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Kysely, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "./client.ts";
import { generateTypes } from "./codegen.ts";
import { redactDatabaseUrl, resolveDatabaseUrl, withDatabase } from "./config.ts";
import type { DB } from "./generated/database.ts";
import { defaultMigrationsDir, loadMigrations } from "./migrations.ts";
import { probeDatabase } from "./probe.ts";
import {
  getStatus,
  MigrationLockError,
  migrateDown,
  migrateDownAll,
  migrateUp,
  migrationLockKey,
} from "./runner.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

const reachable = await probeDatabase(serverUrl);
if (!reachable && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const suiteName = reachable
  ? "schema migrations against a throwaway database"
  : `schema migrations (skipped: no database at ${redactDatabaseUrl(serverUrl)}, run pnpm infra:up)`;

const expectedTables = [
  "alert_message",
  "alert_scope",
  "area",
  "area_place",
  "catalog_version",
  "category",
  "cause_code",
  "cause_map",
  "cause_map_current",
  "event",
  "facility_equipment",
  "facility_state",
  "feed_version",
  "fleet_rule",
  "formation_observation",
  "geography_columns",
  "geometry_columns",
  "history_archive_day",
  "id_map",
  "ingest_run",
  "land",
  "land_area",
  "land_category_day",
  "land_category_hour",
  "land_day",
  "land_hour",
  "line_colour",
  "line_day",
  "livery",
  "livery_colour",
  "livery_series",
  "match_backlog",
  "notice_link",
  "notice_link_reach",
  "operator",
  "operator_alias",
  "place_alias",
  "place_region",
  "raw_object",
  "raw_object_segment",
  "recording_gap",
  "route",
  "rt_payload",
  "rt_rebuild_forecast",
  "rt_rebuild_job",
  "rt_rebuild_segment",
  "rt_rebuild_stop_event",
  "segment_day",
  "segment_obs",
  "service_calendar",
  "service_calendar_date",
  "shape_pattern",
  "shape_registry",
  "shape_stub",
  "signal_notice_key",
  "signal_payload",
  "source",
  "source_holder",
  "spatial_ref_sys",
  "stat_bin",
  "stat_segment",
  "stat_stop",
  "station_day",
  "station_hour",
  "station_tier",
  "stop_event",
  "stop_event_forecast",
  "stop_place",
  "stop_place_display_name",
  "stop_place_height",
  "stop_place_land",
  "stop_place_search_name",
  "stop_place_weather_site",
  "stop_point",
  "stop_time",
  "track_notice",
  "track_notice_shown",
  "track_place",
  "track_reading",
  "track_section",
  "track_sighting",
  "track_withheld",
  "train_day",
  "train_notice",
  "train_notice_board",
  "train_notice_statistic",
  "trip",
  "trip_instance",
  "trip_instance_source",
  "trip_pattern",
  "trip_pattern_shape",
  "trip_pattern_stop",
  "trip_product",
  "vehicle_photo",
  "vehicle_series",
  "vehicle_series_operator",
  "verbund",
  "warning_area",
  "warning_gap",
  "warning_text",
  "warning_text_shown",
  "warning_version",
  "weather_obs_day",
  "weather_obs_file",
  "weather_obs_hour",
  "weather_obs_period",
  "weather_site",
  "weather_site_product",
];

const expectedConstraints = [
  "alert_message.alert_message_content_hash_hex",
  "alert_message.alert_message_first_raw_object_id_fkey",
  "alert_message.alert_message_key_not_blank",
  "alert_message.alert_message_pkey",
  "alert_message.alert_message_seen_order",
  "alert_message.alert_message_selector_count_range",
  "alert_message.alert_message_source_id_fkey",
  "alert_scope.alert_scope_first_raw_object_id_fkey",
  "alert_scope.alert_scope_message_fkey",
  "alert_scope.alert_scope_one_target",
  "alert_scope.alert_scope_seen_order",
  "alert_scope.alert_scope_stop_place_id_fkey",
  "alert_scope.alert_scope_trip_instance_id_fkey",
  "area.area_ags_format",
  "area.area_ags_only_municipal",
  "area.area_county_id_format",
  "area.area_geom_valid",
  "area.area_geometry_credit_not_blank",
  "area.area_geometry_licence_format",
  "area.area_heights_order",
  "area.area_id_rule",
  "area.area_kind_known",
  "area.area_land_code_fkey",
  "area.area_land_german",
  "area.area_land_present",
  "area.area_name_not_blank",
  "area.area_outline_drawable_rule",
  "area.area_pkey",
  "area.area_source_id_fkey",
  "area.area_source_sha256_hex",
  "area_place.area_place_area_fkey",
  "area_place.area_place_distances_non_negative",
  "area_place.area_place_feed_version_id_fkey",
  "area_place.area_place_kind_placed",
  "area_place.area_place_pkey",
  "area_place.area_place_relation_known",
  "area_place.area_place_relation_rule",
  "area_place.area_place_stop_place_id_fkey",
  "catalog_version.catalog_version_pkey",
  "catalog_version.catalog_version_row_counts_object",
  "catalog_version.catalog_version_sha256_hex",
  "category.category_code_format",
  "category.category_name_de_not_blank",
  "category.category_name_not_blank",
  "category.category_name_pl_not_blank",
  "category.category_names_source_id_fkey",
  "category.category_names_sourced",
  "category.category_pkey",
  "category.category_sort_order_key",
  "cause_code.cause_code_family_known",
  "cause_code.cause_code_format",
  "cause_code.cause_code_in_family",
  "cause_code.cause_code_label_key",
  "cause_code.cause_code_pkey",
  "cause_map.cause_map_cause_code_fkey",
  "cause_map.cause_map_pkey",
  "cause_map.cause_map_scheme_known",
  "cause_map.cause_map_value_not_blank",
  "cause_map.cause_map_version_positive",
  "event.event_pkey",
  "event.event_raw_object_id_fkey",
  "event.event_source_id_fkey",
  "event.event_trip_instance_id_fkey",
  "event.event_type_known",
  "facility_equipment.facility_equipment_pkey",
  "facility_equipment.facility_equipment_seen_order",
  "facility_equipment.facility_equipment_source_id_fkey",
  "facility_equipment.facility_equipment_type_known",
  "facility_state.facility_state_missing_unknown",
  "facility_state.facility_state_pkey",
  "facility_state.facility_state_position_pair",
  "facility_state.facility_state_previous_known",
  "facility_state.facility_state_producer_format",
  "facility_state.facility_state_raw_object_id_fkey",
  "facility_state.facility_state_source_id_fkey",
  "facility_state.facility_state_state_known",
  "facility_state.facility_state_type_known",
  "feed_version.feed_version_categories_present",
  "feed_version.feed_version_loaded_when_done",
  "feed_version.feed_version_pkey",
  "feed_version.feed_version_raw_object_id_fkey",
  "feed_version.feed_version_run_fkey",
  "feed_version.feed_version_sha256_hex",
  "feed_version.feed_version_source_id_fkey",
  "feed_version.feed_version_source_sha256_key",
  "feed_version.feed_version_status_known",
  "feed_version.feed_version_valid_order",
  "fleet_rule.fleet_rule_category_code_fkey",
  "fleet_rule.fleet_rule_category_shape",
  "fleet_rule.fleet_rule_dates_in_order",
  "fleet_rule.fleet_rule_evidence_not_blank",
  "fleet_rule.fleet_rule_id_format",
  "fleet_rule.fleet_rule_line_shape",
  "fleet_rule.fleet_rule_operator_id_fkey",
  "fleet_rule.fleet_rule_operator_shape",
  "fleet_rule.fleet_rule_pkey",
  "fleet_rule.fleet_rule_scope_known",
  "fleet_rule.fleet_rule_source_id_fkey",
  "fleet_rule.fleet_rule_train_numbers_on_lines",
  "fleet_rule.fleet_rule_units_range",
  "formation_observation.formation_observation_cars_range",
  "formation_observation.formation_observation_length_range",
  "formation_observation.formation_observation_pkey",
  "formation_observation.formation_observation_raw_sha256_hex",
  "formation_observation.formation_observation_series_id_format",
  "formation_observation.formation_observation_source_id_format",
  "formation_observation.formation_observation_train_number_format",
  "formation_observation.formation_observation_units_range",
  "history_archive_day.history_archive_day_legs_check",
  "history_archive_day.history_archive_day_pkey",
  "history_archive_day.history_archive_day_source_id_fkey",
  "history_archive_day.history_archive_day_stop_events_check",
  "id_map.id_map_entity_known",
  "id_map.id_map_pkey",
  "id_map.id_map_seen_order",
  "id_map.id_map_source_id_fkey",
  "id_map.id_map_source_key_not_blank",
  "ingest_run.ingest_run_app_version_not_blank",
  "ingest_run.ingest_run_finished_after_start",
  "ingest_run.ingest_run_finished_when_done",
  "ingest_run.ingest_run_id_source_key",
  "ingest_run.ingest_run_job_format",
  "ingest_run.ingest_run_pkey",
  "ingest_run.ingest_run_source_id_fkey",
  "ingest_run.ingest_run_status_known",
  "land.land_ars_format",
  "land.land_ars_key",
  "land.land_ars_present",
  "land.land_code_format",
  "land.land_display_order_key",
  "land.land_pkey",
  "land_area.land_area_edition_not_blank",
  "land_area.land_area_german",
  "land_area.land_area_land_code_fkey",
  "land_area.land_area_pkey",
  "land_area.land_area_sha256_hex",
  "land_area.land_area_valid",
  "line_colour.line_colour_background_hex_format",
  "line_colour.line_colour_border_hex_format",
  "line_colour.line_colour_id_format",
  "line_colour.line_colour_line_name_not_blank",
  "line_colour.line_colour_operator_id_fkey",
  "line_colour.line_colour_pkey",
  "line_colour.line_colour_shape_known",
  "line_colour.line_colour_source_id_fkey",
  "line_colour.line_colour_text_hex_format",
  "line_colour.line_colour_wikidata_qid_format",
  "livery.livery_id_format",
  "livery.livery_missing_object",
  "livery.livery_name_not_blank",
  "livery.livery_operator_id_fkey",
  "livery.livery_pkey",
  "livery.livery_source_id_fkey",
  "livery.livery_updated_after_created",
  "livery.livery_valid_order",
  "livery_colour.livery_colour_hex_format",
  "livery_colour.livery_colour_hex_source_id_fkey",
  "livery_colour.livery_colour_hex_sourced",
  "livery_colour.livery_colour_index_range",
  "livery_colour.livery_colour_livery_id_fkey",
  "livery_colour.livery_colour_name_not_blank",
  "livery_colour.livery_colour_pkey",
  "livery_colour.livery_colour_ral_format",
  "livery_colour.livery_colour_role_known",
  "livery_colour.livery_colour_source_id_fkey",
  "livery_series.livery_series_livery_id_fkey",
  "livery_series.livery_series_pkey",
  "livery_series.livery_series_series_id_fkey",
  "match_backlog.match_backlog_entity_key_not_blank",
  "match_backlog.match_backlog_first_raw_object_id_fkey",
  "match_backlog.match_backlog_pkey",
  "match_backlog.match_backlog_reason_format",
  "match_backlog.match_backlog_seen_order",
  "match_backlog.match_backlog_source_id_fkey",
  "notice_link.notice_link_competitors_positive",
  "notice_link.notice_link_complete",
  "notice_link.notice_link_decided_by_known",
  "notice_link.notice_link_linked_choice",
  "notice_link.notice_link_method_known",
  "notice_link.notice_link_outcome_known",
  "notice_link.notice_link_pkey",
  "notice_link.notice_link_producer_format",
  "notice_link.notice_link_source_id_fkey",
  "notice_link.notice_link_stop_index_positive",
  "notice_link.notice_link_stop_key_not_blank",
  "notice_link_reach.notice_link_reach_class_known",
  "notice_link_reach.notice_link_reach_counts_add_up",
  "notice_link_reach.notice_link_reach_counts_positive",
  "notice_link_reach.notice_link_reach_pkey",
  "notice_link_reach.notice_link_reach_producer_format",
  "notice_link_reach.notice_link_reach_source_id_fkey",
  "operator.operator_brand_name_not_blank",
  "operator.operator_catalog_source_id_fkey",
  "operator.operator_catalogued_has_brand",
  "operator.operator_country_code_format",
  "operator.operator_field_sources_object",
  "operator.operator_id_format",
  "operator.operator_legal_name_not_blank",
  "operator.operator_missing_object",
  "operator.operator_name_not_blank",
  "operator.operator_name_source_id_fkey",
  "operator.operator_parents_array",
  "operator.operator_pkey",
  "operator.operator_updated_after_created",
  "operator.operator_valid_order",
  "operator.operator_website_url_http",
  "operator.operator_wikidata_basis_source_id_fkey",
  "operator.operator_wikidata_complete",
  "operator.operator_wikidata_qid_format",
  "operator.operator_wikidata_role_known",
  "operator_alias.operator_alias_not_blank",
  "operator_alias.operator_alias_operator_id_fkey",
  "operator_alias.operator_alias_pkey",
  "operator_alias.operator_alias_seen_order",
  "operator_alias.operator_alias_source_id_fkey",
  "operator_alias.operator_alias_valid_order",
  "place_alias.place_alias_alias_not_blank",
  "place_alias.place_alias_folded_form",
  "place_alias.place_alias_input_file_format",
  "place_alias.place_alias_input_sha256_hex",
  "place_alias.place_alias_language_known",
  "place_alias.place_alias_licence_format",
  "place_alias.place_alias_pkey",
  "place_alias.place_alias_rank_positive",
  "place_alias.place_alias_source_field_known",
  "place_alias.place_alias_source_id_fkey",
  "place_alias.place_alias_source_item_format",
  "place_alias.place_alias_status_rule",
  "place_alias.place_alias_target_rule",
  "place_region.place_region_ags_format",
  "place_region.place_region_county_ids_format",
  "place_region.place_region_extent_rule",
  "place_region.place_region_id_format",
  "place_region.place_region_input_file_format",
  "place_region.place_region_input_sha256_hex",
  "place_region.place_region_land_code_fkey",
  "place_region.place_region_land_german",
  "place_region.place_region_licence_format",
  "place_region.place_region_members_present",
  "place_region.place_region_names_not_blank",
  "place_region.place_region_pkey",
  "place_region.place_region_source_id_fkey",
  "raw_object.raw_object_bytes_non_negative",
  "raw_object.raw_object_content_type_not_blank",
  "raw_object.raw_object_http_status_range",
  "raw_object.raw_object_object_key_key",
  "raw_object.raw_object_object_key_relative",
  "raw_object.raw_object_observed_at_present",
  "raw_object.raw_object_pkey",
  "raw_object.raw_object_request_url_no_userinfo",
  "raw_object.raw_object_run_fkey",
  "raw_object.raw_object_sha256_hex",
  "raw_object.raw_object_source_id_fkey",
  "raw_object_segment.raw_object_segment_base_before",
  "raw_object_segment.raw_object_segment_format_version_positive",
  "raw_object_segment.raw_object_segment_frame_range",
  "raw_object_segment.raw_object_segment_key_relative",
  "raw_object_segment.raw_object_segment_pkey",
  "raw_object_segment.raw_object_segment_position_key",
  "raw_object_segment.raw_object_segment_raw_object_id_fkey",
  "raw_object_segment.raw_object_segment_seq_non_negative",
  "recording_gap.recording_gap_order",
  "recording_gap.recording_gap_pkey",
  "recording_gap.recording_gap_source_id_fkey",
  "route.route_category_code_fkey",
  "route.route_category_rule_not_blank",
  "route.route_feed_version_id_fkey",
  "route.route_key_not_blank",
  "route.route_operator_id_fkey",
  "route.route_pkey",
  "rt_payload.rt_payload_fold_source_id_fkey",
  "rt_payload.rt_payload_pkey",
  "rt_payload.rt_payload_raw_object_id_fkey",
  "rt_payload.rt_payload_source_id_fkey",
  "rt_rebuild_forecast.rt_rebuild_forecast_pkey",
  "rt_rebuild_job.rt_rebuild_job_pkey",
  "rt_rebuild_job.rt_rebuild_job_single",
  "rt_rebuild_segment.rt_rebuild_segment_pkey",
  "rt_rebuild_stop_event.rt_rebuild_stop_event_pkey",
  "segment_obs.segment_obs_from_stop_place_id_fkey",
  "segment_obs.segment_obs_gain",
  "segment_obs.segment_obs_leg_order",
  "segment_obs.segment_obs_pkey",
  "segment_obs.segment_obs_raw_object_id_fkey",
  "segment_obs.segment_obs_source_id_fkey",
  "segment_obs.segment_obs_to_stop_place_id_fkey",
  "segment_obs.segment_obs_trip_instance_id_fkey",
  "service_calendar.service_calendar_date_order",
  "service_calendar.service_calendar_dates_together",
  "service_calendar.service_calendar_feed_version_id_fkey",
  "service_calendar.service_calendar_pkey",
  "service_calendar.service_calendar_weekdays_range",
  "service_calendar_date.service_calendar_date_exception_known",
  "service_calendar_date.service_calendar_date_pkey",
  "service_calendar_date.service_calendar_date_service_fkey",
  "shape_pattern.shape_pattern_geom_valid",
  "shape_pattern.shape_pattern_hash_hex",
  "shape_pattern.shape_pattern_length_positive",
  "shape_pattern.shape_pattern_licence_not_blank",
  "shape_pattern.shape_pattern_method_known",
  "shape_pattern.shape_pattern_pkey",
  "shape_pattern.shape_pattern_qa_status_known",
  "shape_pattern.shape_pattern_shape_no_key",
  "shape_pattern.shape_pattern_source_note_not_blank",
  "shape_pattern.shape_pattern_spans_paired",
  "shape_pattern.shape_pattern_stop_arcs_ordered",
  "shape_pattern.shape_pattern_stops_present",
  "shape_pattern.shape_pattern_straight_is_fallback",
  "shape_registry.shape_registry_epoch_positive",
  "shape_registry.shape_registry_note_not_blank",
  "shape_registry.shape_registry_pkey",
  "shape_stub.shape_stub_end_known",
  "shape_stub.shape_stub_geom_valid",
  "shape_stub.shape_stub_length_range",
  "shape_stub.shape_stub_licence_not_blank",
  "shape_stub.shape_stub_pkey",
  "shape_stub.shape_stub_shape_no_fkey",
  "shape_stub.shape_stub_side_known",
  "shape_stub.shape_stub_source_note_not_blank",
  "shape_stub.shape_stub_version_positive",
  "signal_notice_key.signal_notice_key_fingerprint_format",
  "signal_notice_key.signal_notice_key_pkey",
  "signal_notice_key.signal_notice_key_singleton",
  "signal_payload.signal_payload_pkey",
  "signal_payload.signal_payload_producer_format",
  "signal_payload.signal_payload_raw_object_id_fkey",
  "signal_payload.signal_payload_source_id_fkey",
  "source.source_attribution_not_blank",
  "source.source_id_format",
  "source.source_licence_not_blank",
  "source.source_name_not_blank",
  "source.source_pkey",
  "source_holder.source_holder_name_not_blank",
  "source_holder.source_holder_pkey",
  "source_holder.source_holder_position_range",
  "source_holder.source_holder_role_known",
  "source_holder.source_holder_source_id_format",
  "source_holder.source_holder_url_https",
  "stat_bin.stat_bin_bounds",
  "stat_bin.stat_bin_kind_known",
  "stat_bin.stat_bin_order",
  "stat_bin.stat_bin_pkey",
  "stat_bin.stat_bin_unit_rule",
  "station_tier.station_tier_counts",
  "station_tier.station_tier_decided_by_known",
  "station_tier.station_tier_decided_source_id_fkey",
  "station_tier.station_tier_eva_range",
  "station_tier.station_tier_feed_version_id_fkey",
  "station_tier.station_tier_geom_lon_lat",
  "station_tier.station_tier_grid_only_promotes",
  "station_tier.station_tier_land_code_fkey",
  "station_tier.station_tier_members_hold_station",
  "station_tier.station_tier_name_not_blank",
  "station_tier.station_tier_pkey",
  "station_tier.station_tier_rule_version_format",
  "station_tier.station_tier_stada_complete",
  "station_tier.station_tier_stada_decides_with_price_class",
  "station_tier.station_tier_stada_match_known",
  "station_tier.station_tier_stada_sha256_hex",
  "station_tier.station_tier_station_id_fkey",
  "station_tier.station_tier_tier_range",
  "stop_event.stop_event_final_quality_known",
  "stop_event.stop_event_final_quality_present",
  "stop_event.stop_event_pkey",
  "stop_event.stop_event_prediction_kind_known",
  "stop_event.stop_event_raw_object_id_fkey",
  "stop_event.stop_event_source_id_fkey",
  "stop_event.stop_event_stop_index_range",
  "stop_event.stop_event_stop_place_id_fkey",
  "stop_event.stop_event_trip_instance_id_fkey",
  "stop_event_forecast.stop_event_forecast_pkey",
  "stop_event_forecast.stop_event_forecast_raw_object_id_fkey",
  "stop_event_forecast.stop_event_forecast_source_id_fkey",
  "stop_event_forecast.stop_event_forecast_stop_index_range",
  "stop_event_forecast.stop_event_forecast_trip_instance_id_fkey",
  "stop_place.stop_place_country_code_format",
  "stop_place.stop_place_dhid_format",
  "stop_place.stop_place_dhid_key",
  "stop_place.stop_place_eva_range",
  "stop_place.stop_place_geom_lon_lat",
  "stop_place.stop_place_geom_source_id_fkey",
  "stop_place.stop_place_geom_source_present",
  "stop_place.stop_place_ifopt_format",
  "stop_place.stop_place_ifopt_key",
  "stop_place.stop_place_name_not_blank",
  "stop_place.stop_place_name_source_id_fkey",
  "stop_place.stop_place_pkey",
  "stop_place.stop_place_uic_range",
  "stop_place.stop_place_updated_after_created",
  "stop_place_display_name.stop_place_display_name_not_blank",
  "stop_place_display_name.stop_place_display_name_pkey",
  "stop_place_display_name.stop_place_display_name_rule_format",
  "stop_place_display_name.stop_place_display_name_source_id_fkey",
  "stop_place_display_name.stop_place_display_name_stop_place_id_fkey",
  "stop_place_height.stop_place_height_feed_version_id_fkey",
  "stop_place_height.stop_place_height_pkey",
  "stop_place_height.stop_place_height_range",
  "stop_place_height.stop_place_height_sha256_hex",
  "stop_place_height.stop_place_height_source_not_blank",
  "stop_place_height.stop_place_height_stop_place_id_fkey",
  "stop_place_land.stop_place_land_edition_present",
  "stop_place_land.stop_place_land_land_code_fkey",
  "stop_place_land.stop_place_land_method_known",
  "stop_place_land.stop_place_land_method_rule",
  "stop_place_land.stop_place_land_pkey",
  "stop_place_land.stop_place_land_stop_place_id_fkey",
  "stop_place_search_name.stop_place_search_name_not_blank",
  "stop_place_search_name.stop_place_search_name_pkey",
  "stop_place_search_name.stop_place_search_name_source_id_fkey",
  "stop_place_search_name.stop_place_search_name_stop_place_id_fkey",
  "stop_place_weather_site.stop_place_weather_site_band_complete",
  "stop_place_weather_site.stop_place_weather_site_band_fkey",
  "stop_place_weather_site.stop_place_weather_site_band_rule",
  "stop_place_weather_site.stop_place_weather_site_distance_non_negative",
  "stop_place_weather_site.stop_place_weather_site_feed_version_id_fkey",
  "stop_place_weather_site.stop_place_weather_site_height_rule",
  "stop_place_weather_site.stop_place_weather_site_limit_positive",
  "stop_place_weather_site.stop_place_weather_site_limit_rule",
  "stop_place_weather_site.stop_place_weather_site_nearest_fkey",
  "stop_place_weather_site.stop_place_weather_site_pkey",
  "stop_place_weather_site.stop_place_weather_site_site_is_nearest",
  "stop_place_weather_site.stop_place_weather_site_stop_place_id_fkey",
  "stop_point.stop_point_dhid_format",
  "stop_point.stop_point_dhid_key",
  "stop_point.stop_point_geom_lon_lat",
  "stop_point.stop_point_geom_source_id_fkey",
  "stop_point.stop_point_geom_source_present",
  "stop_point.stop_point_ifopt_format",
  "stop_point.stop_point_ifopt_key",
  "stop_point.stop_point_name_not_blank",
  "stop_point.stop_point_name_source_id_fkey",
  "stop_point.stop_point_name_source_present",
  "stop_point.stop_point_pkey",
  "stop_point.stop_point_platform_code_not_blank",
  "stop_point.stop_point_stop_place_id_fkey",
  "stop_point.stop_point_updated_after_created",
  "stop_time.stop_time_drop_off_known",
  "stop_time.stop_time_index_range",
  "stop_time.stop_time_order",
  "stop_time.stop_time_pickup_known",
  "stop_time.stop_time_pkey",
  "stop_time.stop_time_trip_fkey",
  "track_notice.track_notice_category_known",
  "track_notice.track_notice_effects_known",
  "track_notice.track_notice_kind_known",
  "track_notice.track_notice_message_hash_hex",
  "track_notice.track_notice_period_order",
  "track_notice.track_notice_pkey",
  "track_notice.track_notice_sections_array",
  "track_notice.track_notice_source_id_fkey",
  "track_notice.track_notice_term_not_blank",
  "track_notice.track_notice_windows_array",
  "track_place.track_place_name_not_blank",
  "track_place.track_place_pkey",
  "track_place.track_place_ril100_not_blank",
  "track_reading.track_reading_fingerprint_hex",
  "track_reading.track_reading_pkey",
  "track_reading.track_reading_producer_format",
  "track_reading.track_reading_sha256_hex",
  "track_reading.track_reading_source_id_fkey",
  "track_section.track_section_from_ril100_fkey",
  "track_section.track_section_pkey",
  "track_section.track_section_to_ril100_fkey",
  "track_sighting.track_sighting_pkey",
  "track_sighting.track_sighting_reading_fkey",
  "track_sighting.track_sighting_track_notice_id_fkey",
  "track_withheld.track_withheld_message_hash_hex",
  "track_withheld.track_withheld_pkey",
  "track_withheld.track_withheld_source_id_fkey",
  "train_notice.train_notice_cause_code_fkey",
  "train_notice.train_notice_closed_once",
  "train_notice.train_notice_deleted_seen",
  "train_notice.train_notice_first_raw_object_id_fkey",
  "train_notice.train_notice_free_count",
  "train_notice.train_notice_keys_not_blank",
  "train_notice.train_notice_kind_known",
  "train_notice.train_notice_link_complete",
  "train_notice.train_notice_neutral_keeps_no_source_value",
  "train_notice.train_notice_pkey",
  "train_notice.train_notice_producer_format",
  "train_notice.train_notice_seen_order",
  "train_notice.train_notice_source_id_fkey",
  "train_notice.train_notice_superseded_after",
  "train_notice.train_notice_validity_order",
  "train_notice.train_notice_variant_format",
  "train_notice.train_notice_withdrawn_after",
  "trip.trip_category_code_fkey",
  "trip.trip_direction_known",
  "trip.trip_pattern_fkey",
  "trip.trip_pkey",
  "trip.trip_route_fkey",
  "trip.trip_service_fkey",
  "trip.trip_time_order",
  "trip_instance.trip_instance_backfill_unlinked",
  "trip_instance.trip_instance_category_code_fkey",
  "trip_instance.trip_instance_feed_version_id_fkey",
  "trip_instance.trip_instance_first_raw_object_id_fkey",
  "trip_instance.trip_instance_first_source_id_fkey",
  "trip_instance.trip_instance_operator_id_fkey",
  "trip_instance.trip_instance_origin_stop_place_id_fkey",
  "trip_instance.trip_instance_pkey",
  "trip_instance.trip_instance_static_or_added",
  "trip_instance.trip_instance_train_number_not_blank",
  "trip_instance_source.trip_instance_source_last_raw_object_id_fkey",
  "trip_instance_source.trip_instance_source_pkey",
  "trip_instance_source.trip_instance_source_seen_order",
  "trip_instance_source.trip_instance_source_source_id_fkey",
  "trip_instance_source.trip_instance_source_trip_instance_id_fkey",
  "trip_pattern.trip_pattern_pkey",
  "trip_pattern.trip_pattern_route_fkey",
  "trip_pattern.trip_pattern_stop_count_min",
  "trip_pattern_shape.trip_pattern_shape_group_method_known",
  "trip_pattern_shape.trip_pattern_shape_pattern_fkey",
  "trip_pattern_shape.trip_pattern_shape_pkey",
  "trip_pattern_shape.trip_pattern_shape_shape_hash_fkey",
  "trip_pattern_stop.trip_pattern_stop_index_range",
  "trip_pattern_stop.trip_pattern_stop_pattern_fkey",
  "trip_pattern_stop.trip_pattern_stop_pkey",
  "trip_pattern_stop.trip_pattern_stop_stop_point_id_fkey",
  "trip_product.trip_product_format",
  "trip_product.trip_product_pkey",
  "trip_product.trip_product_rule_format",
  "trip_product.trip_product_source_id_fkey",
  "trip_product.trip_product_trip_fkey",
  "vehicle_photo.vehicle_photo_author_not_blank",
  "vehicle_photo.vehicle_photo_cc_licence_linked",
  "vehicle_photo.vehicle_photo_file_title_format",
  "vehicle_photo.vehicle_photo_focus_range",
  "vehicle_photo.vehicle_photo_id_format",
  "vehicle_photo.vehicle_photo_id_of_series",
  "vehicle_photo.vehicle_photo_large_size",
  "vehicle_photo.vehicle_photo_licence_allowed",
  "vehicle_photo.vehicle_photo_links_https",
  "vehicle_photo.vehicle_photo_mime_known",
  "vehicle_photo.vehicle_photo_page_url_commons",
  "vehicle_photo.vehicle_photo_pkey",
  "vehicle_photo.vehicle_photo_rank_range",
  "vehicle_photo.vehicle_photo_reviewer_format",
  "vehicle_photo.vehicle_photo_series_id_fkey",
  "vehicle_photo.vehicle_photo_series_rank_key",
  "vehicle_photo.vehicle_photo_sha256_format",
  "vehicle_photo.vehicle_photo_small_size",
  "vehicle_photo.vehicle_photo_user_review_known",
  "vehicle_series.vehicle_series_cars_range",
  "vehicle_series.vehicle_series_field_sources_object",
  "vehicle_series.vehicle_series_id_format",
  "vehicle_series.vehicle_series_length_range",
  "vehicle_series.vehicle_series_missing_object",
  "vehicle_series.vehicle_series_name_not_blank",
  "vehicle_series.vehicle_series_pkey",
  "vehicle_series.vehicle_series_priority_known",
  "vehicle_series.vehicle_series_source_id_fkey",
  "vehicle_series.vehicle_series_speed_range",
  "vehicle_series.vehicle_series_traction_known",
  "vehicle_series.vehicle_series_unit_kind_known",
  "vehicle_series.vehicle_series_updated_after_created",
  "vehicle_series.vehicle_series_wikidata_qid_format",
  "vehicle_series_operator.vehicle_series_operator_operator_id_fkey",
  "vehicle_series_operator.vehicle_series_operator_pkey",
  "vehicle_series_operator.vehicle_series_operator_series_id_fkey",
  "vehicle_series_operator.vehicle_series_operator_source_id_fkey",
  "verbund.verbund_abbr_not_blank",
  "verbund.verbund_field_sources_object",
  "verbund.verbund_id_format",
  "verbund.verbund_laender_known",
  "verbund.verbund_missing_object",
  "verbund.verbund_name_not_blank",
  "verbund.verbund_pkey",
  "verbund.verbund_source_id_fkey",
  "verbund.verbund_updated_after_created",
  "verbund.verbund_website_url_http",
  "verbund.verbund_wikidata_qid_format",
  "warning_area.warning_area_kind_known",
  "warning_area.warning_area_limits_order",
  "warning_area.warning_area_pkey",
  "warning_area.warning_area_warning_version_id_fkey",
  "warning_gap.warning_gap_order",
  "warning_gap.warning_gap_pkey",
  "warning_gap.warning_gap_reason_known",
  "warning_gap.warning_gap_warning_version_id_fkey",
  "warning_text.warning_text_closed_after_known",
  "warning_text.warning_text_first_raw_object_id_fkey",
  "warning_text.warning_text_language_not_blank",
  "warning_text.warning_text_pkey",
  "warning_text.warning_text_police_expires",
  "warning_text.warning_text_seen_order",
  "warning_text.warning_text_source_id_fkey",
  "warning_text.warning_text_variant_format",
  "warning_text.warning_text_version_fkey",
  "warning_version.warning_version_attribution_not_blank",
  "warning_version.warning_version_closed_after_known",
  "warning_version.warning_version_closed_by_rule",
  "warning_version.warning_version_closed_complete",
  "warning_version.warning_version_closed_reason_known",
  "warning_version.warning_version_display_known",
  "warning_version.warning_version_feed_known",
  "warning_version.warning_version_first_raw_object_id_fkey",
  "warning_version.warning_version_geom_lhp_only",
  "warning_version.warning_version_message_id_not_blank",
  "warning_version.warning_version_msg_type_known",
  "warning_version.warning_version_natural_key",
  "warning_version.warning_version_pkey",
  "warning_version.warning_version_police_feed",
  "warning_version.warning_version_police_key",
  "warning_version.warning_version_police_not_shown",
  "warning_version.warning_version_producer_format",
  "warning_version.warning_version_seen_order",
  "warning_version.warning_version_source_id_fkey",
  "warning_version.warning_version_source_updated_lhp_only",
  "warning_version.warning_version_variant_format",
  "weather_obs_day.weather_obs_day_pkey",
  "weather_obs_day.weather_obs_day_producer_format",
  "weather_obs_day.weather_obs_day_quality_known",
  "weather_obs_day.weather_obs_day_site_range",
  "weather_obs_day.weather_obs_day_snow_depth_file_id_fkey",
  "weather_obs_day.weather_obs_day_snow_depth_range",
  "weather_obs_file.weather_obs_file_bytes_positive",
  "weather_obs_file.weather_obs_file_counts",
  "weather_obs_file.weather_obs_file_member_product",
  "weather_obs_file.weather_obs_file_pkey",
  "weather_obs_file.weather_obs_file_produced_after_fetch",
  "weather_obs_file.weather_obs_file_producer_format",
  "weather_obs_file.weather_obs_file_product_known",
  "weather_obs_file.weather_obs_file_sha256_hex",
  "weather_obs_file.weather_obs_file_site_range",
  "weather_obs_file.weather_obs_file_source_id_fkey",
  "weather_obs_file.weather_obs_file_span",
  "weather_obs_file.weather_obs_file_url_https",
  "weather_obs_file.weather_obs_file_url_sha256_key",
  "weather_obs_hour.weather_obs_hour_from_a_file",
  "weather_obs_hour.weather_obs_hour_gust_file_id_fkey",
  "weather_obs_hour.weather_obs_hour_gust_from_file",
  "weather_obs_hour.weather_obs_hour_gust_range",
  "weather_obs_hour.weather_obs_hour_pkey",
  "weather_obs_hour.weather_obs_hour_precipitation_file_id_fkey",
  "weather_obs_hour.weather_obs_hour_precipitation_from_file",
  "weather_obs_hour.weather_obs_hour_precipitation_range",
  "weather_obs_hour.weather_obs_hour_producer_format",
  "weather_obs_hour.weather_obs_hour_quality_known",
  "weather_obs_hour.weather_obs_hour_site_range",
  "weather_obs_hour.weather_obs_hour_temperature_file_id_fkey",
  "weather_obs_hour.weather_obs_hour_temperature_from_file",
  "weather_obs_hour.weather_obs_hour_temperature_range",
  "weather_obs_hour.weather_obs_hour_whole_hour",
  "weather_obs_period.weather_obs_period_file_id_fkey",
  "weather_obs_period.weather_obs_period_order",
  "weather_obs_period.weather_obs_period_pkey",
  "weather_site.weather_site_geom_lon_lat",
  "weather_site.weather_site_id_range",
  "weather_site.weather_site_land_code_fkey",
  "weather_site.weather_site_land_german",
  "weather_site.weather_site_name_not_blank",
  "weather_site.weather_site_pkey",
  "weather_site.weather_site_source_id_fkey",
  "weather_site_product.weather_site_product_active_released",
  "weather_site_product.weather_site_product_dates_order",
  "weather_site_product.weather_site_product_group_known",
  "weather_site_product.weather_site_product_pkey",
  "weather_site_product.weather_site_product_resolution_known",
  "weather_site_product.weather_site_product_sha256_hex",
  "weather_site_product.weather_site_product_site_id_fkey",
  "weather_site_product.weather_site_product_source_url_https",
];

const expectedIndexes = [
  "alert_message.alert_message_pkey (source_id, alert_key, content_hash)",
  "alert_scope.alert_scope_place_idx (stop_place_id) WHERE (stop_place_id IS NOT NULL)",
  "alert_scope.alert_scope_place_key (source_id, alert_key, content_hash, stop_place_id) WHERE (stop_place_id IS NOT NULL)",
  "alert_scope.alert_scope_trip_idx (trip_instance_id) WHERE (trip_instance_id IS NOT NULL)",
  "alert_scope.alert_scope_trip_key (source_id, alert_key, content_hash, trip_instance_id) WHERE (trip_instance_id IS NOT NULL)",
  "area.area_geom_idx USING gist (geom)",
  "area.area_pkey (area_kind, area_id)",
  "area_place.area_place_area_idx (area_kind, area_id, feed_version_id)",
  "area_place.area_place_one_cell_idx (feed_version_id, stop_place_id, area_kind) WHERE (relation <> 'near'::text)",
  "area_place.area_place_pkey (feed_version_id, stop_place_id, area_kind, area_id)",
  "catalog_version.catalog_version_pkey (content_sha256)",
  "category.category_pkey (category_code)",
  "category.category_sort_order_key (sort_order)",
  "cause_code.cause_code_one_neutral ((true)) WHERE neutral",
  "cause_code.cause_code_pkey (cause_code)",
  "cause_map.cause_map_pkey (scheme, source_value, map_version)",
  "event.event_instance_idx (trip_instance_id, occurred_at)",
  "event.event_pkey (event_id, occurred_at)",
  "facility_equipment.facility_equipment_pkey (equipment_number)",
  "facility_state.facility_state_pkey (equipment_number, observed_at)",
  "facility_state.facility_state_station_idx (station_number, observed_at DESC)",
  "feed_version.feed_version_pkey (feed_version_id)",
  "feed_version.feed_version_source_published_idx (source_id, published_on DESC)",
  "feed_version.feed_version_source_sha256_key (source_id, sha256)",
  "fleet_rule.fleet_rule_operator_idx (operator_id, category_code)",
  "fleet_rule.fleet_rule_pkey (rule_id)",
  "formation_observation.formation_observation_day_idx (service_date)",
  "formation_observation.formation_observation_pkey (source_id, service_date, train_number)",
  "formation_observation.formation_observation_train_idx (train_number, service_date DESC)",
  "history_archive_day.history_archive_day_pkey (service_date)",
  "id_map.id_map_canonical_idx (entity, canonical_id)",
  "id_map.id_map_pkey (source_id, entity, source_key)",
  "ingest_run.ingest_run_id_source_key (ingest_run_id, source_id)",
  "ingest_run.ingest_run_pkey (ingest_run_id)",
  "ingest_run.ingest_run_source_started_idx (source_id, started_at DESC)",
  "land.land_ars_key (ars)",
  "land.land_display_order_key (display_order)",
  "land.land_pkey (land_code)",
  "land_area.land_area_geom_idx USING gist (geom)",
  "land_area.land_area_pkey (land_code)",
  "line_colour.line_colour_agency_line_idx (delfi_agency_key, line_name)",
  "line_colour.line_colour_operator_line_idx (operator_id, line_name)",
  "line_colour.line_colour_pkey (line_colour_id)",
  "livery.livery_operator_idx (operator_id)",
  "livery.livery_pkey (livery_id)",
  "livery_colour.livery_colour_pkey (livery_id, colour_index)",
  "livery_series.livery_series_pkey (livery_id, series_id)",
  "livery_series.livery_series_series_idx (series_id)",
  "match_backlog.match_backlog_pkey (source_id, entity_key, service_date, reason)",
  "match_backlog.match_backlog_reason_idx (source_id, reason, service_date)",
  "notice_link.notice_link_pkey (service_date, source_id, stop_key)",
  "notice_link.notice_link_trip_idx (trip_instance_id, stop_index) WHERE (trip_instance_id IS NOT NULL)",
  "notice_link_reach.notice_link_reach_pkey (service_date, source_id, train_class)",
  "operator.operator_pkey (operator_id)",
  "operator.operator_wikidata_qid_idx (wikidata_qid)",
  "operator_alias.operator_alias_operator_idx (operator_id)",
  "operator_alias.operator_alias_pkey (source_id, alias)",
  "place_alias.place_alias_pkey (alias_folded, language, target_kind, target_id)",
  "place_alias.place_alias_source_item_idx (source_item)",
  "place_alias.place_alias_target_idx (target_kind, target_id)",
  "place_region.place_region_pkey (region_id)",
  "raw_object.raw_object_ingest_run_idx (ingest_run_id)",
  "raw_object.raw_object_object_key_key (object_key)",
  "raw_object.raw_object_pkey (raw_object_id)",
  "raw_object.raw_object_sha256_idx (sha256)",
  "raw_object.raw_object_source_fetched_idx (source_id, fetched_at DESC)",
  "raw_object.raw_object_source_observed_idx (source_id, observed_at DESC)",
  "raw_object_segment.raw_object_segment_pkey (raw_object_id)",
  "raw_object_segment.raw_object_segment_position_key (segment_key, seq)",
  "recording_gap.recording_gap_pkey (source_id, gap_start)",
  "route.route_operator_idx (operator_id)",
  "route.route_pkey (feed_version_id, route_key)",
  "rt_payload.rt_payload_observed_idx (observed_at)",
  "rt_payload.rt_payload_pkey (raw_object_id)",
  "rt_payload.rt_payload_processed_idx (processed_at)",
  "rt_payload.rt_payload_source_observed_idx (source_id, observed_at)",
  "rt_rebuild_forecast.rt_rebuild_forecast_pkey (trip_instance_id, stop_index, source_id, observed_at)",
  "rt_rebuild_job.rt_rebuild_job_pkey (singleton)",
  "rt_rebuild_segment.rt_rebuild_segment_pkey (service_date, trip_instance_id, from_index, source_id)",
  "rt_rebuild_stop_event.rt_rebuild_stop_event_pkey (service_date, trip_instance_id, stop_index, source_id)",
  "segment_obs.segment_obs_pkey (service_date, trip_instance_id, from_index, source_id)",
  "segment_obs.segment_obs_places_idx (from_stop_place_id, to_stop_place_id, service_date)",
  "service_calendar.service_calendar_pkey (feed_version_id, service_key)",
  "service_calendar_date.service_calendar_date_pkey (feed_version_id, service_key, service_date)",
  "shape_pattern.shape_pattern_geom_idx USING gist (geom)",
  "shape_pattern.shape_pattern_pkey (shape_hash)",
  "shape_pattern.shape_pattern_qa_status_idx (qa_status)",
  "shape_pattern.shape_pattern_shape_no_key (shape_no)",
  "shape_registry.shape_registry_pkey (epoch)",
  "shape_stub.shape_stub_pkey (shape_no, side)",
  "signal_notice_key.signal_notice_key_pkey (singleton)",
  "signal_payload.signal_payload_pkey (raw_object_id)",
  "signal_payload.signal_payload_source_observed_idx (source_id, observed_at)",
  "source.source_pkey (source_id)",
  'source_holder.source_holder_pkey (source_id, "position")',
  "stat_bin.stat_bin_pkey (kind, bin)",
  "station_tier.station_tier_geom_idx USING gist (geom)",
  "station_tier.station_tier_member_ids_idx USING gin (member_ids)",
  "station_tier.station_tier_pkey (feed_version_id, station_id)",
  "station_tier.station_tier_tier_idx (feed_version_id, tier)",
  "stop_event.stop_event_instance_idx (trip_instance_id, stop_index)",
  "stop_event.stop_event_pkey (service_date, trip_instance_id, stop_index, source_id)",
  "stop_event_forecast.stop_event_forecast_cancelled_idx (trip_instance_id, observed_at) WHERE cancelled",
  "stop_event_forecast.stop_event_forecast_observed_brin USING brin (observed_at) WITH (autosummarize='on')",
  "stop_event_forecast.stop_event_forecast_pkey (trip_instance_id, stop_index, source_id, observed_at)",
  "stop_place.stop_place_dhid_key (dhid)",
  "stop_place.stop_place_eva_idx (eva)",
  "stop_place.stop_place_geom_idx USING gist (geom)",
  "stop_place.stop_place_ifopt_key (ifopt)",
  "stop_place.stop_place_pkey (stop_place_id)",
  "stop_place.stop_place_uic_idx (uic)",
  "stop_place_display_name.stop_place_display_name_pkey (stop_place_id)",
  "stop_place_height.stop_place_height_pkey (feed_version_id, stop_place_id)",
  "stop_place_land.stop_place_land_land_idx (land_code)",
  "stop_place_land.stop_place_land_pkey (stop_place_id)",
  "stop_place_search_name.stop_place_search_name_pkey (stop_place_id, name)",
  "stop_place_weather_site.stop_place_weather_site_pkey (feed_version_id, stop_place_id, parameter_group, resolution)",
  "stop_place_weather_site.stop_place_weather_site_site_idx (site_id, parameter_group, resolution) WHERE (site_id IS NOT NULL)",
  "stop_point.stop_point_dhid_key (dhid)",
  "stop_point.stop_point_geom_idx USING gist (geom)",
  "stop_point.stop_point_ifopt_key (ifopt)",
  "stop_point.stop_point_pkey (stop_point_id)",
  "stop_point.stop_point_stop_place_idx (stop_place_id)",
  "stop_time.stop_time_pkey (feed_version_id, trip_key, stop_index)",
  "track_notice.track_notice_message_idx (source_id, message_hash)",
  "track_notice.track_notice_pkey (track_notice_id)",
  "track_place.track_place_pkey (ril100)",
  "track_reading.track_reading_pkey (source_id, observed_at)",
  "track_section.track_section_pkey (from_ril100, to_ril100)",
  "track_sighting.track_sighting_notice_idx (track_notice_id)",
  "track_sighting.track_sighting_pkey (source_id, observed_at, track_notice_id)",
  "track_withheld.track_withheld_pkey (source_id, message_hash)",
  "train_notice.train_notice_pkey (service_date, source_id, stop_key, notice_key, variant)",
  "train_notice.train_notice_station_idx (station_eva, scheduled_at)",
  "train_notice.train_notice_train_idx (service_date, train_number)",
  "train_notice.train_notice_trip_idx (trip_instance_id, stop_index) WHERE (trip_instance_id IS NOT NULL)",
  "trip.trip_pattern_idx (feed_version_id, trip_pattern_id)",
  "trip.trip_pkey (feed_version_id, trip_key)",
  "trip.trip_route_idx (feed_version_id, route_key)",
  "trip.trip_short_name_idx (feed_version_id, short_name)",
  "trip_instance.trip_instance_pkey (trip_instance_id)",
  "trip_instance.trip_instance_service_date_idx (service_date)",
  "trip_instance.trip_instance_trip_idx (feed_version_id, trip_key)",
  "trip_instance_source.trip_instance_source_pkey (trip_instance_id, source_id)",
  "trip_pattern.trip_pattern_pkey (feed_version_id, trip_pattern_id)",
  "trip_pattern.trip_pattern_route_idx (feed_version_id, route_key)",
  "trip_pattern_shape.trip_pattern_shape_hash_idx (shape_hash)",
  "trip_pattern_shape.trip_pattern_shape_pkey (feed_version_id, trip_pattern_id)",
  "trip_pattern_shape.trip_pattern_shape_review_flags_idx USING gin (review_flags)",
  "trip_pattern_stop.trip_pattern_stop_pkey (feed_version_id, trip_pattern_id, stop_index)",
  "trip_pattern_stop.trip_pattern_stop_point_idx (stop_point_id)",
  "trip_product.trip_product_pkey (feed_version_id, trip_key)",
  "vehicle_photo.vehicle_photo_pkey (photo_id)",
  "vehicle_photo.vehicle_photo_series_rank_key (series_id, rank)",
  "vehicle_series.vehicle_series_pkey (series_id)",
  "vehicle_series.vehicle_series_wikidata_qid_idx (wikidata_qid)",
  "vehicle_series_operator.vehicle_series_operator_operator_idx (operator_id)",
  "vehicle_series_operator.vehicle_series_operator_pkey (series_id, operator_id)",
  "verbund.verbund_laender_idx USING gin (laender)",
  "verbund.verbund_pkey (verbund_id)",
  "warning_area.warning_area_cell_idx (area_kind, area_id)",
  "warning_area.warning_area_pkey (warning_version_id, area_kind, area_id)",
  "warning_gap.warning_gap_pkey (warning_version_id, closed_at)",
  "warning_text.warning_text_pkey (warning_version_id, language, text_variant)",
  "warning_version.warning_version_geom_idx USING gist (geom) WHERE (geom IS NOT NULL)",
  "warning_version.warning_version_known_idx (known_at)",
  "warning_version.warning_version_message_idx (feed, message_id)",
  "warning_version.warning_version_natural_key (feed, message_id, variant)",
  "warning_version.warning_version_pkey (warning_version_id)",
  "warning_version.warning_version_police_key (warning_version_id, police)",
  "warning_version.warning_version_references_idx USING gin (reference_ids)",
  "weather_obs_day.weather_obs_day_pkey (site_id, obs_date)",
  "weather_obs_file.weather_obs_file_pkey (file_id)",
  "weather_obs_file.weather_obs_file_site_idx (site_id, product)",
  "weather_obs_file.weather_obs_file_url_sha256_key (url, sha256)",
  "weather_obs_hour.weather_obs_hour_pkey (site_id, obs_hour)",
  "weather_obs_period.weather_obs_period_pkey (file_id, first_date)",
  "weather_site.weather_site_geom_idx USING gist (geom)",
  "weather_site.weather_site_pkey (site_id)",
  "weather_site_product.weather_site_product_active_idx (parameter_group, resolution) WHERE active",
  "weather_site_product.weather_site_product_pkey (site_id, parameter_group, resolution)",
];

const sha = "a".repeat(64);

const migrations = await loadMigrations();
const versions = migrations.map((migration) => migration.version);
const probeVersion = (versions.at(-1) ?? 0) + 1;
const probeFile = (name: string, direction: "up" | "down") =>
  `${String(probeVersion).padStart(4, "0")}_${name}.${direction}.sql`;

describe.skipIf(!reachable)(suiteName, () => {
  const databaseName =
    process.env.GERLINES_TEST_DATABASE_NAME ?? `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  const runner = { databaseUrl, lockWaitMs: 1000 };
  let admin: pg.Client;
  let db: Kysely<DB>;

  async function rows<T extends pg.QueryResultRow>(text: string): Promise<T[]> {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      return (await client.query<T>(text)).rows;
    } finally {
      await client.end();
    }
  }

  async function publicTables(): Promise<string[]> {
    const result = await rows<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = 'public' ORDER BY table_name`,
    );
    return result.map((row) => row.name);
  }

  async function extensions(): Promise<Record<string, string>> {
    const result = await rows<{ extname: string; extversion: string }>(
      "SELECT extname, extversion FROM pg_extension ORDER BY extname",
    );
    return Object.fromEntries(result.map((row) => [row.extname, row.extversion]));
  }

  async function appliedVersions(): Promise<number[]> {
    const status = await getStatus(runner);
    return status.filter((row) => row.state === "applied").map((row) => row.version);
  }

  async function seedSourceAndRun(sourceId: string): Promise<string> {
    await db
      .insertInto("source")
      .values({
        source_id: sourceId,
        name: `Test source ${sourceId}`,
        licence: "CC-BY-4.0",
        attribution: "Test attribution",
      })
      .execute();
    const run = await db
      .insertInto("ingest_run")
      .values({ source_id: sourceId, job: "poll", app_version: "0.0.0-test" })
      .returning("ingest_run_id")
      .executeTakeFirstOrThrow();
    return run.ingest_run_id;
  }

  function rawObject(sourceId: string, ingestRunId: string, objectKey: string) {
    return {
      source_id: sourceId,
      ingest_run_id: ingestRunId,
      object_key: objectKey,
      sha256: sha,
      bytes: 1234,
      content_type: "application/json",
      fetched_at: new Date("2026-10-24T00:00:00Z"),
      http_status: 200,
    };
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(databaseName)} TEMPLATE template0`);
    db = createDatabase({ databaseUrl, applicationName: "gerlines-db-test", maxConnections: 2 });
  });

  afterAll(async () => {
    await db?.destroy();
    if (admin) {
      await admin.query(
        `DROP DATABASE IF EXISTS ${admin.escapeIdentifier(databaseName)} WITH (FORCE)`,
      );
      await admin.end();
    }
  });

  it("starts from an empty database with every migration pending", async () => {
    expect(await publicTables()).toEqual([]);
    expect(await extensions()).toEqual({ plpgsql: "1.0" });
    expect(await appliedVersions()).toEqual([]);
  });

  it("migrates all the way up in version order", async () => {
    const applied = await migrateUp(runner);
    expect(applied.map((m) => `${m.version} ${m.name}`)).toEqual(
      migrations.map((m) => `${m.version} ${m.name}`),
    );
    expect(applied.map((m) => `${m.version} ${m.name}`)).toEqual(
      expect.arrayContaining([
        "1 extensions",
        "4 id_map",
        "10 catalog",
        "11 timetable",
        "30 realtime",
      ]),
    );
    expect(await appliedVersions()).toEqual(versions);
    expect(await migrateUp(runner)).toEqual([]);
  });

  it("records checksums and durations in the migration table", async () => {
    const history = await rows<{ version: number; up_checksum: string; duration_ms: number }>(
      "SELECT version, up_checksum, duration_ms FROM gerlines_meta.migration ORDER BY version",
    );
    expect(history.map((row) => row.version)).toEqual(versions);
    for (const row of history) {
      expect(row.up_checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(row.duration_ms).toBeGreaterThanOrEqual(0);
    }
  });

  it("installs TimescaleDB 2.31 and PostGIS 3.6", async () => {
    const installed = await extensions();
    expect(installed.timescaledb).toMatch(/^2\.31\./);
    expect(installed.postgis).toMatch(/^3\.6\./);
  });

  it("runs the Timescale License build that compression and continuous aggregates need", async () => {
    const [setting] = await rows<{ license: string }>(
      "SELECT current_setting('timescaledb.license') AS license",
    );
    expect(setting?.license).toBe("timescale");
  });

  it("lets only the statistic and the board view read train_notice, so a new view must bring the persons rule first", async () => {
    const readers = await rows<{ reader: string }>(
      `SELECT DISTINCT view_name || ' reads ' || table_name AS reader FROM information_schema.view_table_usage
        WHERE table_schema = 'public'
          AND table_name IN ('train_notice', 'train_notice_board', 'train_notice_statistic') ORDER BY 1`,
    );
    expect(readers.map((row) => row.reader)).toEqual([
      "train_notice_board reads train_notice",
      "train_notice_statistic reads train_notice",
    ]);
    const materialised = await rows<{ name: string }>(
      `SELECT matviewname AS name FROM pg_matviews WHERE definition ~ 'train_notice'
       UNION ALL
       SELECT view_name FROM timescaledb_information.continuous_aggregates WHERE hypertable_name = 'train_notice'`,
    );
    expect(materialised).toEqual([]);
  });

  it("lets no view and no function read the link tables, which give a neutral row's stop key back", async () => {
    const views = await rows<{ reader: string }>(
      `SELECT DISTINCT view_name || ' reads ' || table_name AS reader FROM information_schema.view_table_usage
        WHERE table_schema = 'public' AND table_name IN ('notice_link', 'notice_link_reach') ORDER BY 1`,
    );
    expect(views).toEqual([]);
    const functions = await rows<{ name: string }>(
      `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'toolkit_experimental')
          AND n.nspname !~ '^_?timescaledb'
          AND (p.prosrc ~ 'notice_link'
               OR (p.prosqlbody IS NOT NULL AND pg_get_function_sqlbody(p.oid) ~ 'notice_link'))`,
    );
    expect(functions).toEqual([]);
    const [board] = await rows<{ comment: string }>(
      `SELECT obj_description('train_notice_board'::regclass, 'pg_class') AS comment`,
    );
    expect(board?.comment).toContain("lead to notice_link");
  });

  it("lets no function or procedure of ours read train_notice, and sees one that does", async () => {
    const readers = () =>
      rows<{ name: string }>(
        `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'toolkit_experimental')
            AND n.nspname !~ '^_?timescaledb'
            AND (p.prosrc ~ 'train_notice'
                 OR (p.prosqlbody IS NOT NULL AND pg_get_function_sqlbody(p.oid) ~ 'train_notice'))
          ORDER BY 1`,
      );
    expect(await readers()).toEqual([]);
    await rows(
      `CREATE FUNCTION probe_notice_counts() RETURNS TABLE (eva integer, n bigint) LANGUAGE sql STABLE
         AS 'SELECT station_eva, count(*) FROM train_notice GROUP BY station_eva'`,
    );
    try {
      expect(await readers()).toEqual([{ name: "public.probe_notice_counts" }]);
    } finally {
      await rows(`DROP FUNCTION probe_notice_counts()`);
    }
    expect(await readers()).toEqual([]);
  });

  it("creates exactly the expected tables and the realtime hypertables", async () => {
    expect(await publicTables()).toEqual(expectedTables);
    const hypertables = await rows<{ name: string }>(
      "SELECT hypertable_name AS name FROM timescaledb_information.hypertables ORDER BY 1",
    );
    expect(hypertables.map((row) => row.name)).toEqual([
      "event",
      "facility_state",
      "notice_link",
      "segment_obs",
      "stop_event",
      "stop_event_forecast",
      "train_notice",
      "weather_obs_hour",
    ]);
  });

  it("moves realtime chunks to the columnstore two days after their range, in day chunks", async () => {
    const policies = await rows<{ name: string; after: string }>(
      `SELECT hypertable_name AS name, config->>'compress_after' AS after
         FROM timescaledb_information.jobs WHERE proc_name = 'policy_compression'
          AND hypertable_name IN ('event', 'segment_obs', 'stop_event', 'stop_event_forecast') ORDER BY 1`,
    );
    expect(policies).toEqual(
      ["event", "segment_obs", "stop_event", "stop_event_forecast"].map((name) => ({
        name,
        after: "2 days",
      })),
    );
    const intervals = await rows<{ name: string; interval: string }>(
      `SELECT hypertable_name AS name, time_interval::text AS interval
         FROM timescaledb_information.dimensions WHERE hypertable_name IN ('event', 'segment_obs', 'stop_event', 'stop_event_forecast') ORDER BY 1`,
    );
    expect(intervals.map((row) => row.interval)).toEqual(["1 day", "1 day", "1 day", "1 day"]);
    const segmentBy = await rows<{ name: string; columns: string }>(
      `SELECT hypertable_name AS name, string_agg(attname, ',' ORDER BY attname) AS columns
         FROM timescaledb_information.compression_settings
        WHERE segmentby_column_index IS NOT NULL
          AND hypertable_name IN ('event', 'segment_obs', 'stop_event', 'stop_event_forecast')
        GROUP BY 1 ORDER BY 1`,
    );
    expect(segmentBy.map((row) => row.columns)).toEqual([
      "source_id",
      "source_id",
      "source_id",
      "source_id",
    ]);
  });

  it("moves the rollups to the columnstore: level 1 in day chunks after 3 days, segment_day after 35, the rest after 14", async () => {
    const policies = await rows<{ name: string; after: string }>(
      `SELECT hypertable_name AS name, config->>'compress_after' AS after
         FROM timescaledb_information.jobs WHERE proc_name = 'policy_compression'
          AND hypertable_name NOT IN ('event', 'segment_obs', 'stop_event', 'stop_event_forecast') ORDER BY 1`,
    );
    expect(policies).toEqual([
      { name: "land_category_day", after: "14 days" },
      { name: "land_category_hour", after: "14 days" },
      { name: "line_day", after: "14 days" },
      { name: "segment_day", after: "35 days" },
      { name: "stat_segment", after: "3 days" },
      { name: "stat_stop", after: "3 days" },
      { name: "station_day", after: "14 days" },
      { name: "station_hour", after: "14 days" },
      { name: "train_day", after: "14 days" },
      { name: "train_notice", after: "2 days" },
      { name: "weather_obs_hour", after: "45 days" },
    ]);
    const settings = await rows<{
      name: string;
      segmentby: string;
      orderby: string;
      interval: string;
    }>(
      `SELECT ca.user_view_name::text AS name, array_to_string(s.segmentby, ',') AS segmentby,
              array_to_string(s.orderby, ',') AS orderby, d.time_interval::text AS interval
         FROM _timescaledb_catalog.continuous_agg ca
         JOIN _timescaledb_catalog.hypertable h ON h.id = ca.mat_hypertable_id
         JOIN _timescaledb_catalog.compression_settings s
           ON s.relid = format('%I.%I', h.schema_name, h.table_name)::regclass
         JOIN timescaledb_information.dimensions d ON d.hypertable_name = h.table_name
        ORDER BY 1`,
    );
    expect(settings).toEqual([
      {
        name: "land_category_day",
        segmentby: "land_code",
        orderby: "category_code,day",
        interval: "10 days",
      },
      {
        name: "land_category_hour",
        segmentby: "land_code",
        orderby: "category_code,local_hour,day",
        interval: "10 days",
      },
      {
        name: "line_day",
        segmentby: "category_code",
        orderby: "line_name,operator_id,day",
        interval: "10 days",
      },
      {
        name: "segment_day",
        segmentby: "",
        orderby: "from_stop_place_id,to_stop_place_id,day",
        interval: "10 days",
      },
      {
        name: "stat_segment",
        segmentby: "category_code",
        orderby: "train_number,trip_instance_id,from_index,day",
        interval: "1 day",
      },
      {
        name: "stat_stop",
        segmentby: "category_code",
        orderby: "trip_instance_id,stop_index,day",
        interval: "1 day",
      },
      {
        name: "station_day",
        segmentby: "category_code",
        orderby: "stop_place_id,operator_id,day",
        interval: "10 days",
      },
      {
        name: "station_hour",
        segmentby: "category_code",
        orderby: "stop_place_id,local_hour,day",
        interval: "10 days",
      },
      {
        name: "train_day",
        segmentby: "category_code",
        orderby: "train_number,operator_id,line_name,day",
        interval: "10 days",
      },
    ]);
  });

  it("creates exactly the expected constraints", async () => {
    const result = await rows<{ name: string }>(
      `SELECT c.conrelid::regclass::text || '.' || c.conname AS name
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.conrelid::regclass::text <> 'spatial_ref_sys'
          AND c.contype <> 'n'
        ORDER BY 1`,
    );
    expect(result.map((row) => row.name)).toEqual(expectedConstraints);
  });

  it("creates exactly the expected indexes", async () => {
    const result = await rows<{ name: string }>(
      `SELECT tablename || '.' || indexname || ' ' ||
              regexp_replace(indexdef, '^.* ON public\\.[a-z_]+ (USING btree )?', '') AS name
         FROM pg_indexes
        WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys'
        ORDER BY 1`,
    );
    expect(result.map((row) => row.name)).toEqual(expectedIndexes);
  });

  it("stores stop geometry as points in EPSG:4326", async () => {
    const result = await rows<{ name: string }>(
      `SELECT f_table_name || '.' || f_geometry_column || ' ' || type || ' ' || srid AS name
         FROM geometry_columns WHERE f_table_schema = 'public' ORDER BY 1`,
    );
    expect(result.map((row) => row.name)).toEqual([
      "area.geom MULTIPOLYGON 4326",
      "land_area.geom MULTIPOLYGON 25832",
      "shape_pattern.geom LINESTRING 4326",
      "shape_stub.geom LINESTRING 4326",
      "station_tier.geom POINT 4326",
      "stop_place.geom POINT 4326",
      "stop_point.geom POINT 4326",
      "track_notice.points MULTIPOINT 4326",
      "track_notice_shown.points MULTIPOINT 4326",
      "track_place.geom POINT 4326",
      "track_section.geom LINESTRING 4326",
      "warning_version.geom GEOMETRY 4326",
      "weather_site.geom POINT 4326",
    ]);
  });

  it("matches the committed Kysely types", async () => {
    await expect(generateTypes({ databaseUrl, verify: true })).resolves.toContain(
      "export interface DB",
    );
  });

  it("writes provenance rows with time-ordered UUIDv7 ids and a running default", async () => {
    const runId = await seedSourceAndRun("test-provenance");
    expect(runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const run = await db
      .selectFrom("ingest_run")
      .select(["status", "finished_at"])
      .where("ingest_run_id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(run).toEqual({ status: "running", finished_at: null });
    const object = await db
      .insertInto("raw_object")
      .values(rawObject("test-provenance", runId, "test-provenance/2026-10-24/a.json.zst"))
      .returning(["bytes", "fetched_at"])
      .executeTakeFirstOrThrow();
    expect(object).toEqual({ bytes: "1234", fetched_at: new Date("2026-10-24T00:00:00Z") });
  });

  it("rejects provenance rows that break the rules", async () => {
    const runId = await seedSourceAndRun("test-rules");
    await seedSourceAndRun("test-other");
    const base = rawObject("test-rules", runId, "test-rules/x.json");
    const cases: [Record<string, unknown>, string][] = [
      [{ source_id: "test-other" }, "raw_object_run_fkey"],
      [{ sha256: "ABC" }, "raw_object_sha256_hex"],
      [{ object_key: "test-rules/../etc/passwd" }, "raw_object_object_key_relative"],
      [{ object_key: "/absolute/path" }, "raw_object_object_key_relative"],
      [{ http_status: 700 }, "raw_object_http_status_range"],
      [{ bytes: -1 }, "raw_object_bytes_non_negative"],
      [
        { request_url: ["https://user", "made-up@example.org/feed"].join(":") },
        "raw_object_request_url_no_userinfo",
      ],
      [{ request_url: "HTTPS://token@example.org/feed" }, "raw_object_request_url_no_userinfo"],
    ];
    for (const [override, constraint] of cases) {
      await expect(
        db
          .insertInto("raw_object")
          .values({ ...base, ...override })
          .execute(),
      ).rejects.toMatchObject({ constraint });
    }
    await db
      .insertInto("raw_object")
      .values({ ...base, request_url: "https://example.org/feed?contact=ops@example.org" })
      .execute();
    await expect(db.insertInto("raw_object").values(base).execute()).rejects.toMatchObject({
      constraint: "raw_object_object_key_key",
    });
    await expect(
      db
        .updateTable("ingest_run")
        .set({ status: "succeeded" })
        .where("ingest_run_id", "=", runId)
        .execute(),
    ).rejects.toMatchObject({ constraint: "ingest_run_finished_when_done" });
    await expect(
      db
        .insertInto("source")
        .values({ source_id: "Bad Id", name: "x", licence: "x", attribution: "x" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "source_id_format" });
  });

  it("stores recorder segment positions and gaps and rejects rows that break their rules", async () => {
    const runId = await seedSourceAndRun("test-recording");
    const insertObject = async (key: string) =>
      (
        await db
          .insertInto("raw_object")
          .values({ ...rawObject("test-recording", runId, key), content_encoding: "zstd-patch-v1" })
          .returning("raw_object_id")
          .executeTakeFirstOrThrow()
      ).raw_object_id;
    const first = await insertObject("test-recording/2026-10-25/09/00000");
    const second = await insertObject("test-recording/2026-10-25/09/00001");
    const backfilled = await db
      .insertInto("raw_object")
      .values({
        ...rawObject("test-recording", runId, "test-recording/2026-10-25/09.backfill/00000"),
        observed_at: new Date("2026-10-23T09:06:01Z"),
      })
      .returning(["observed_at", "fetched_at"])
      .executeTakeFirstOrThrow();
    expect(backfilled.observed_at).toEqual(new Date("2026-10-23T09:06:01Z"));
    const defaulted = await db
      .selectFrom("raw_object")
      .select(["observed_at", "fetched_at"])
      .where("raw_object_id", "=", first)
      .executeTakeFirstOrThrow();
    expect(defaulted.observed_at).toEqual(defaulted.fetched_at);
    const segment = {
      raw_object_id: first,
      segment_key: "test-recording/2026-10-25/09.seg.zst",
      seq: 0,
      base_seq: null,
      frame_offset: 120,
      frame_bytes: 2048,
      format_version: 1,
    };
    await db.insertInto("raw_object_segment").values(segment).execute();
    const cases: [Record<string, unknown>, string][] = [
      [{ seq: 0 }, "raw_object_segment_position_key"],
      [{ seq: 1, base_seq: 1 }, "raw_object_segment_base_before"],
      [{ seq: -1 }, "raw_object_segment_seq_non_negative"],
      [{ seq: 1, frame_bytes: 0 }, "raw_object_segment_frame_range"],
      [{ seq: 1, segment_key: "../escape.seg.zst" }, "raw_object_segment_key_relative"],
      [{ seq: 1, format_version: 0 }, "raw_object_segment_format_version_positive"],
    ];
    for (const [override, constraint] of cases) {
      await expect(
        db
          .insertInto("raw_object_segment")
          .values({ ...segment, raw_object_id: second, ...override })
          .execute(),
      ).rejects.toMatchObject({ constraint });
    }
    await db.deleteFrom("raw_object").where("raw_object_id", "=", first).execute();
    const remaining = await db.selectFrom("raw_object_segment").select("raw_object_id").execute();
    expect(remaining).toEqual([]);

    const gap = {
      source_id: "test-recording",
      gap_start: new Date("2026-10-25T00:58:20Z"),
      gap_end: new Date("2026-10-25T01:03:20Z"),
    };
    await db.insertInto("recording_gap").values(gap).execute();
    await expect(
      db
        .insertInto("recording_gap")
        .values({ ...gap, gap_start: new Date("2026-10-25T02:00:00Z"), gap_end: gap.gap_start })
        .execute(),
    ).rejects.toMatchObject({ constraint: "recording_gap_order" });
  });

  it("stores stops with typed ids and finds them with a spatial query", async () => {
    await seedSourceAndRun("test-stops");
    const placeId = "00000000-0000-5000-8000-000000000001";
    await db
      .insertInto("stop_place")
      .values({
        stop_place_id: placeId,
        name: "Berlin Hbf",
        name_source_id: "test-stops",
        geom_source_id: "test-stops",
        dhid: "de:11000:900003201",
        eva: 8011160,
        uic: 8011160,
        country_code: "DE",
        geom: sql<string>`ST_SetSRID(ST_MakePoint(13.369545, 52.525592), 4326)`,
      })
      .execute();
    await db
      .insertInto("stop_point")
      .values({
        stop_point_id: "00000000-0000-5000-8000-000000000002",
        stop_place_id: placeId,
        platform_code: "1",
        geom_source_id: "test-stops",
        dhid: "de:11000:900003201:1:50",
        geom: sql<string>`ST_SetSRID(ST_MakePoint(13.3696, 52.5257), 4326)`,
      })
      .execute();
    const near = await db
      .selectFrom("stop_place")
      .select("name")
      .where(
        sql<boolean>`ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint(13.37, 52.525), 4326)::geography, 500)`,
      )
      .execute();
    expect(near).toEqual([{ name: "Berlin Hbf" }]);
  });

  it("rejects stops that break the rules", async () => {
    const place = (id: number, extra: Record<string, unknown>) =>
      db
        .insertInto("stop_place")
        .values({
          stop_place_id: `00000000-0000-5000-8000-0000000001${String(id).padStart(2, "0")}`,
          name: `Stop ${id}`,
          name_source_id: "test-stops",
          ...extra,
        })
        .execute();
    await expect(place(2, { dhid: "11000:9000" })).rejects.toMatchObject({
      constraint: "stop_place_dhid_format",
    });
    await expect(place(3, { country_code: "de" })).rejects.toMatchObject({
      constraint: "stop_place_country_code_format",
    });
    await expect(
      place(4, {
        geom: sql<string>`ST_SetSRID(ST_MakePoint(52.5, 113.4), 4326)`,
        geom_source_id: "test-stops",
      }),
    ).rejects.toMatchObject({ constraint: "stop_place_geom_lon_lat" });
    await expect(
      place(5, {
        geom: sql<string>`ST_SetSRID(ST_MakePoint(1488000, 6894000), 3857)`,
        geom_source_id: "test-stops",
      }),
    ).rejects.toThrow(/SRID/);
    await expect(
      place(6, { geom: sql<string>`ST_SetSRID(ST_MakePoint(13.4, 52.5), 4326)` }),
    ).rejects.toMatchObject({ constraint: "stop_place_geom_source_present" });
    await expect(place(7, { name_source_id: "test-missing" })).rejects.toMatchObject({
      constraint: "stop_place_name_source_id_fkey",
    });
    await expect(
      db
        .insertInto("stop_point")
        .values({
          stop_point_id: "00000000-0000-5000-8000-000000000199",
          stop_place_id: "00000000-0000-5000-8000-000000000198",
        })
        .execute(),
    ).rejects.toMatchObject({ constraint: "stop_point_stop_place_id_fkey" });
    await expect(
      db
        .insertInto("stop_point")
        .values({
          stop_point_id: "00000000-0000-5000-8000-000000000197",
          stop_place_id: "00000000-0000-5000-8000-000000000001",
          name: "Gleis 1",
        })
        .execute(),
    ).rejects.toMatchObject({ constraint: "stop_point_name_source_present" });
  });

  it("lets several stop places share one EVA and UIC number", async () => {
    await db
      .insertInto("stop_place")
      .values({
        stop_place_id: "00000000-0000-5000-8000-000000000003",
        name: "Berlin Hbf (tief)",
        name_source_id: "test-stops",
        dhid: "de:11000:900003200",
        eva: 8011160,
        uic: 8011160,
      })
      .execute();
    const shared = await db
      .selectFrom("stop_place")
      .select("dhid")
      .where("eva", "=", 8011160)
      .where("uic", "=", 8011160)
      .orderBy("dhid")
      .execute();
    expect(shared.map((row) => row.dhid)).toEqual(["de:11000:900003200", "de:11000:900003201"]);
  });

  it("moves updated_at forward on a real change and keeps it on a no-op update", async () => {
    const id = "00000000-0000-5000-8000-000000000004";
    const past = new Date("2026-01-01T00:00:00Z");
    await db
      .insertInto("stop_place")
      .values({
        stop_place_id: id,
        name: "Spandau",
        name_source_id: "test-stops",
        created_at: past,
        updated_at: past,
      })
      .execute();
    const updatedAt = async () =>
      (
        await db
          .selectFrom("stop_place")
          .select("updated_at")
          .where("stop_place_id", "=", id)
          .executeTakeFirstOrThrow()
      ).updated_at;
    await db
      .updateTable("stop_place")
      .set({ name: "Spandau" })
      .where("stop_place_id", "=", id)
      .execute();
    expect(await updatedAt()).toEqual(past);
    await db
      .updateTable("stop_place")
      .set({ name: "Berlin-Spandau" })
      .where("stop_place_id", "=", id)
      .execute();
    expect((await updatedAt()).getTime()).toBeGreaterThan(past.getTime());

    const pointId = "00000000-0000-5000-8000-000000000005";
    await db
      .insertInto("stop_point")
      .values({ stop_point_id: pointId, stop_place_id: id, created_at: past, updated_at: past })
      .execute();
    await db
      .updateTable("stop_point")
      .set({ platform_code: "3" })
      .where("stop_point_id", "=", pointId)
      .execute();
    const point = await db
      .selectFrom("stop_point")
      .select("updated_at")
      .where("stop_point_id", "=", pointId)
      .executeTakeFirstOrThrow();
    expect(point.updated_at.getTime()).toBeGreaterThan(past.getTime());
  });

  it("maps source keys to canonical ids idempotently", async () => {
    await seedSourceAndRun("test-idmap");
    const mapping = {
      source_id: "test-idmap",
      entity: "stop_place",
      source_key: "8011160",
      canonical_id: "00000000-0000-5000-8000-000000000001",
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await db
        .insertInto("id_map")
        .values(mapping)
        .onConflict((oc) => oc.columns(["source_id", "entity", "source_key"]).doNothing())
        .execute();
    }
    await db
      .insertInto("id_map")
      .values({ ...mapping, entity: "stop_point" })
      .execute();
    const mapped = await db
      .selectFrom("id_map")
      .select(["entity", "canonical_id"])
      .where("source_id", "=", "test-idmap")
      .orderBy("entity")
      .execute();
    expect(mapped).toEqual([
      { entity: "stop_place", canonical_id: mapping.canonical_id },
      { entity: "stop_point", canonical_id: mapping.canonical_id },
    ]);
    await expect(
      db
        .insertInto("id_map")
        .values({ ...mapping, entity: "train" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "id_map_entity_known" });
  });

  it("follows the documented id_map upsert rule and reports a changed canonical id", async () => {
    const key = {
      source_id: "test-idmap",
      entity: "stop_place",
      source_key: "8098160",
    } as const;
    const canonical = "00000000-0000-5000-8000-000000000010";
    const upsert = (canonicalId: string, seenAt: Date) =>
      db
        .insertInto("id_map")
        .values({ ...key, canonical_id: canonicalId, first_seen_at: seenAt, last_seen_at: seenAt })
        .onConflict((oc) =>
          oc
            .columns(["source_id", "entity", "source_key"])
            .doUpdateSet({ last_seen_at: (eb) => eb.ref("excluded.last_seen_at") })
            .where("id_map.canonical_id", "=", (eb) => eb.ref("excluded.canonical_id")),
        )
        .executeTakeFirst();
    const first = new Date("2026-10-01T00:00:00Z");
    const later = new Date("2026-10-24T00:00:00Z");
    expect((await upsert(canonical, first)).numInsertedOrUpdatedRows).toBe(1n);
    expect((await upsert(canonical, later)).numInsertedOrUpdatedRows).toBe(1n);
    const conflict = await upsert("00000000-0000-5000-8000-000000000011", later);
    expect(conflict.numInsertedOrUpdatedRows).toBe(0n);
    const stored = await db
      .selectFrom("id_map")
      .select(["canonical_id", "first_seen_at", "last_seen_at"])
      .where("source_key", "=", key.source_key)
      .executeTakeFirstOrThrow();
    expect(stored).toEqual({ canonical_id: canonical, first_seen_at: first, last_seen_at: later });
  });

  it("stores catalogue rows and rejects rows that break the catalogue rules", async () => {
    await seedSourceAndRun("test-catalog");
    const operator = {
      operator_id: "test-catalog-op",
      name: "Test Bahn GmbH",
      name_source_id: "test-catalog",
      brand_name: "Test Bahn",
      catalog_source_id: "test-catalog",
      wikidata_qid: "Q1",
      wikidata_role: "company",
      wikidata_basis_source_id: "test-catalog",
    };
    const operatorCases: [Record<string, unknown>, string][] = [
      [{ wikidata_qid: "P31" }, "operator_wikidata_qid_format"],
      [{ wikidata_role: null }, "operator_wikidata_complete"],
      [{ wikidata_role: "owner" }, "operator_wikidata_role_known"],
      [{ catalog_source_id: null }, "operator_catalogued_has_brand"],
      [{ valid_from: "2020-01-02", valid_to: "2020-01-01" }, "operator_valid_order"],
      [{ website_url: "ftp://example.org" }, "operator_website_url_http"],
    ];
    for (const [override, constraint] of operatorCases) {
      await expect(
        db
          .insertInto("operator")
          .values({ ...operator, ...override })
          .execute(),
      ).rejects.toMatchObject({ constraint });
    }
    await db.insertInto("operator").values(operator).execute();

    const verbund = {
      verbund_id: "test-vv",
      abbr: "TVV",
      name: "Test Verkehrsverbund",
      laender: ["DE-BW", "DE-HE"],
      source_id: "test-catalog",
    };
    await expect(
      db
        .insertInto("verbund")
        .values({ ...verbund, laender: ["DE-XX"] })
        .execute(),
    ).rejects.toMatchObject({ constraint: "verbund_laender_known" });
    await db.insertInto("verbund").values(verbund).execute();

    await db
      .insertInto("vehicle_series")
      .values({
        series_id: "test-412",
        name: "Test 412",
        priority: "P1",
        source_id: "test-catalog",
      })
      .execute();
    await db
      .insertInto("vehicle_series_operator")
      .values({
        series_id: "test-412",
        operator_id: operator.operator_id,
        source_id: "test-catalog",
      })
      .execute();
    await expect(
      db
        .insertInto("vehicle_series")
        .values({ series_id: "test-x", name: "X", priority: "P9", source_id: "test-catalog" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "vehicle_series_priority_known" });

    await db
      .insertInto("livery")
      .values({ livery_id: "test-livery", name: "Test livery", source_id: "test-catalog" })
      .execute();
    const colour = {
      livery_id: "test-livery",
      colour_index: 0,
      role: "body",
      name: "Lichtgrau",
      ral: "RAL 7035",
      source_id: "test-catalog",
    };
    await expect(
      db
        .insertInto("livery_colour")
        .values({ ...colour, hex: "#cbd0cc" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "livery_colour_hex_sourced" });
    await expect(
      db
        .insertInto("livery_colour")
        .values({ ...colour, ral: "7035" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "livery_colour_ral_format" });
    await expect(
      db
        .insertInto("livery_colour")
        .values({ ...colour, colour_index: 9, role: "helmet" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "livery_colour_role_known" });
    await db.insertInto("livery_colour").values(colour).execute();
    await db
      .insertInto("livery_colour")
      .values(
        (["mask", "skirt", "roof"] as const).map((role, i) => ({
          ...colour,
          colour_index: i + 1,
          role,
          name: "Basaltgrau",
          ral: "RAL 7012",
        })),
      )
      .execute();

    const line = {
      line_colour_id: "test-rb-1",
      upstream_operator: "test",
      line_name: "RB 1",
      operator_id: operator.operator_id,
      background_hex: "#24b27d",
      text_hex: "#ffffff",
      shape: "rectangle",
      source_id: "test-catalog",
    };
    await expect(
      db
        .insertInto("line_colour")
        .values({ ...line, shape: "star" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "line_colour_shape_known" });
    await expect(
      db
        .insertInto("line_colour")
        .values({ ...line, background_hex: "#24B27D" })
        .execute(),
    ).rejects.toMatchObject({ constraint: "line_colour_background_hex_format" });
    await db.insertInto("line_colour").values(line).execute();

    await db.deleteFrom("vehicle_series").where("series_id", "=", "test-412").execute();
    const links = await db
      .selectFrom("vehicle_series_operator")
      .select("operator_id")
      .where("series_id", "=", "test-412")
      .execute();
    expect(links).toEqual([]);
    await db.deleteFrom("livery").where("livery_id", "=", "test-livery").execute();
    await db.deleteFrom("line_colour").execute();
    await db.deleteFrom("verbund").execute();
    await db.deleteFrom("operator").where("operator_id", "=", operator.operator_id).execute();
  });

  it("seeds the canonical categories in display order", async () => {
    const categories = await db
      .selectFrom("category")
      .select(["category_code", "is_train"])
      .orderBy("sort_order")
      .execute();
    expect(categories.map((row) => row.category_code)).toEqual([
      "hsr",
      "ld",
      "night",
      "rfast",
      "reg",
      "sbahn",
      "urban",
      "bus",
      "other",
    ]);
    expect(categories.filter((row) => row.is_train)).toHaveLength(6);
  });

  it("stores a timetable version, refuses broken rows and drops it as a whole", async () => {
    const runId = await seedSourceAndRun("test-timetable");
    const raw = await db
      .insertInto("raw_object")
      .values({
        ...rawObject("test-timetable", runId, "inputs/delfi/2026-10-19/delfi-gtfs.zip"),
        content_type: "application/zip",
      })
      .returning("raw_object_id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("operator")
      .values({
        operator_id: "db-fernverkehr-ag",
        name: "DB Fernverkehr AG",
        name_source_id: "test-timetable",
        country_code: "DE",
      })
      .execute();
    await db
      .insertInto("operator_alias")
      .values({
        source_id: "test-timetable",
        alias: "DB Fernverkehr AG",
        operator_id: "db-fernverkehr-ag",
      })
      .execute();
    const version = await db
      .insertInto("feed_version")
      .values({
        source_id: "test-timetable",
        raw_object_id: raw.raw_object_id,
        published_on: "2026-10-19",
        sha256: sha,
        category_codes: ["hsr"],
        ingest_run_id: runId,
      })
      .returning("feed_version_id")
      .executeTakeFirstOrThrow();
    const v = version.feed_version_id;
    const patternId = "00000000-0000-5000-8000-0000000000aa";
    await db
      .insertInto("route")
      .values({
        feed_version_id: v,
        route_key: "r1",
        operator_id: "db-fernverkehr-ag",
        short_name: "1",
        gtfs_route_type: 101,
        category_code: "hsr",
        category_rule: "type:101",
        is_foreign: false,
      })
      .execute();
    await db
      .insertInto("service_calendar")
      .values({
        feed_version_id: v,
        service_key: "s1",
        weekdays: 31,
        start_date: "2026-10-03",
        end_date: "2026-12-12",
      })
      .execute();
    await db
      .insertInto("service_calendar_date")
      .values({
        feed_version_id: v,
        service_key: "s1",
        service_date: "2026-10-03",
        exception_type: 2,
      })
      .execute();
    await db
      .insertInto("trip_pattern")
      .values({ feed_version_id: v, trip_pattern_id: patternId, route_key: "r1", stop_count: 2 })
      .execute();
    await db
      .insertInto("trip_pattern_stop")
      .values(
        [0, 1].map((stop_index) => ({
          feed_version_id: v,
          trip_pattern_id: patternId,
          stop_index,
          stop_point_id: "00000000-0000-5000-8000-000000000002",
        })),
      )
      .execute();
    await db
      .insertInto("trip")
      .values({
        feed_version_id: v,
        trip_key: "t1",
        route_key: "r1",
        service_key: "s1",
        trip_pattern_id: patternId,
        short_name: "571",
        category_code: "hsr",
        is_foreign: false,
        first_departure_s: 28_800,
        last_arrival_s: 34_920,
      })
      .execute();
    await db
      .insertInto("stop_time")
      .values([
        {
          feed_version_id: v,
          trip_key: "t1",
          stop_index: 0,
          stop_sequence: 0,
          departure_s: 28_800,
        },
        { feed_version_id: v, trip_key: "t1", stop_index: 1, stop_sequence: 2, arrival_s: 34_920 },
      ])
      .execute();

    const cases: [() => Promise<unknown>, string][] = [
      [
        () =>
          db
            .insertInto("stop_time")
            .values({
              feed_version_id: v,
              trip_key: "t1",
              stop_index: 2,
              stop_sequence: 3,
              arrival_s: 40_000,
              departure_s: 39_000,
            })
            .execute(),
        "stop_time_order",
      ],
      [
        () =>
          db
            .insertInto("service_calendar")
            .values({ feed_version_id: v, service_key: "s2", weekdays: 200 })
            .execute(),
        "service_calendar_weekdays_range",
      ],
      [
        () =>
          db
            .insertInto("trip_pattern")
            .values({
              feed_version_id: v,
              trip_pattern_id: "00000000-0000-5000-8000-0000000000ab",
              route_key: "r1",
              stop_count: 1,
            })
            .execute(),
        "trip_pattern_stop_count_min",
      ],
      [
        () =>
          db
            .updateTable("feed_version")
            .set({ status: "loaded" })
            .where("feed_version_id", "=", v)
            .execute(),
        "feed_version_loaded_when_done",
      ],
      [
        () =>
          db
            .insertInto("operator")
            .values({ operator_id: "Bad Id", name: "x", name_source_id: "test-timetable" })
            .execute(),
        "operator_id_format",
      ],
      [
        () =>
          db
            .updateTable("route")
            .set({ category_code: "tram" })
            .where("route_key", "=", "r1")
            .execute(),
        "route_category_code_fkey",
      ],
    ];
    for (const [attempt, constraint] of cases) {
      await expect(attempt()).rejects.toMatchObject({ constraint });
    }

    await db.deleteFrom("feed_version").where("feed_version_id", "=", v).execute();
    for (const table of [
      "route",
      "service_calendar",
      "trip_pattern",
      "trip",
      "stop_time",
    ] as const) {
      const [count] = await rows<{ count: string }>(`SELECT count(*) FROM ${table}`);
      expect(count?.count).toBe("0");
    }
  });

  it("numbers shapes for good, links them to patterns and refuses broken shapes", async () => {
    const runId = await seedSourceAndRun("test-shapes");
    const raw = await db
      .insertInto("raw_object")
      .values({
        ...rawObject("test-shapes", runId, "inputs/delfi/2026-10-19/shapes-test.zip"),
        content_type: "application/zip",
      })
      .returning("raw_object_id")
      .executeTakeFirstOrThrow();
    const version = await db
      .insertInto("feed_version")
      .values({
        source_id: "test-shapes",
        raw_object_id: raw.raw_object_id,
        published_on: "2026-10-19",
        sha256: "b".repeat(64),
        category_codes: ["reg"],
        ingest_run_id: runId,
      })
      .returning("feed_version_id")
      .executeTakeFirstOrThrow();
    const v = version.feed_version_id;
    const patternId = "00000000-0000-5000-8000-0000000000ba";
    await db
      .insertInto("route")
      .values({
        feed_version_id: v,
        route_key: "r-shape",
        gtfs_route_type: 106,
        category_code: "reg",
        category_rule: "type:106",
        is_foreign: false,
      })
      .execute();
    await db
      .insertInto("trip_pattern")
      .values({
        feed_version_id: v,
        trip_pattern_id: patternId,
        route_key: "r-shape",
        stop_count: 2,
      })
      .execute();

    const line = "LINESTRING ZM (13.0 52.0 34.5 0, 13.001 52.0 35.0 68.6)";
    const insertShape = (
      hash: string,
      overrides: Partial<Record<string, string>> = {},
    ): Promise<{ shape_no: number }[]> => {
      const values = {
        geom: `ST_GeomFromText('${line}', 4326)`,
        length_m: "68.6",
        stop_arc_m: "'{0,68.6}'",
        method: "'motis'",
        qa_status: "'pass'",
        tunnel_spans: "'{}'",
        ...overrides,
      };
      return rows<{ shape_no: number }>(
        `INSERT INTO shape_pattern (shape_hash, geom, length_m, stop_arc_m, method, qa_status,
           tunnel_spans, source_note, licence)
         VALUES ('${hash}', ${values.geom}, ${values.length_m}, ${values.stop_arc_m},
           ${values.method}, ${values.qa_status}, ${values.tunnel_spans},
           'OpenStreetMap contributors', 'ODbL-1.0')
         RETURNING shape_no`,
      );
    };
    const [first] = await insertShape("1".repeat(64));
    const [second] = await insertShape("2".repeat(64), {
      method: "'straight'",
      qa_status: "'low_quality'",
    });
    const [unmeasured] = await insertShape("5".repeat(64), {
      method: "'straight'",
      qa_status: "'unmeasured'",
      stop_arc_m: "'{0,20,20,68.6}'",
    });
    expect(first?.shape_no).toBeGreaterThan(0);
    expect(second?.shape_no).toBeGreaterThan(first?.shape_no ?? 0);
    expect(unmeasured?.shape_no).toBeGreaterThan(second?.shape_no ?? 0);
    await rows(
      `INSERT INTO trip_pattern_shape (feed_version_id, trip_pattern_id, shape_hash, group_method,
         candidate_verdicts, metrics, review_flags)
       VALUES (${v}, '${patternId}', '${"1".repeat(64)}', 'motis', '{"motis":"pass"}',
         '{"detour":0.95,"detour_low":1.0}', '{floor_by_lower_bound}')`,
    );
    const [linked] = await rows<{ shape_no: number; m_end: number; review_flags: string[] }>(
      `SELECT s.shape_no, ST_M(ST_EndPoint(s.geom)) AS m_end, l.review_flags
         FROM trip_pattern_shape l JOIN shape_pattern s USING (shape_hash)
        WHERE l.trip_pattern_id = '${patternId}'`,
    );
    expect(linked).toEqual({
      shape_no: first?.shape_no,
      m_end: 68.6,
      review_flags: ["floor_by_lower_bound"],
    });

    const cases: [() => Promise<unknown>, string][] = [
      [() => insertShape("3".repeat(64), { method: "'delfi'" }), "shape_pattern_method_known"],
      [
        () => insertShape("3".repeat(64), { method: "'straight'" }),
        "shape_pattern_straight_is_fallback",
      ],
      [
        () => insertShape("3".repeat(64), { qa_status: "'unmeasured'" }),
        "shape_pattern_straight_is_fallback",
      ],
      [
        () => insertShape("3".repeat(64), { stop_arc_m: "'{0,50,20,68.6}'" }),
        "shape_pattern_stop_arcs_ordered",
      ],
      [() => insertShape("3".repeat(64), { length_m: "70" }), "shape_pattern_geom_valid"],
      [() => insertShape("3".repeat(64), { tunnel_spans: "'{10}'" }), "shape_pattern_spans_paired"],
      [
        () => insertShape("3".repeat(64), { stop_arc_m: "'{0,99}'" }),
        "shape_pattern_stop_arcs_ordered",
      ],
      [() => insertShape("NOT-HEX"), "shape_pattern_hash_hex"],
      [
        () =>
          rows(
            `INSERT INTO trip_pattern_shape (feed_version_id, trip_pattern_id, shape_hash,
               group_method)
             VALUES (${v}, '${patternId}', '${"2".repeat(64)}', 'straight')`,
          ),
        "trip_pattern_shape_group_method_known",
      ],
      [
        () => rows(`DELETE FROM shape_pattern WHERE shape_hash = '${"1".repeat(64)}'`),
        "trip_pattern_shape_shape_hash_fkey",
      ],
    ];
    for (const [attempt, constraint] of cases) {
      await expect(attempt()).rejects.toMatchObject({ constraint });
    }

    await db.deleteFrom("feed_version").where("feed_version_id", "=", v).execute();
    const [links] = await rows<{ count: string }>("SELECT count(*) FROM trip_pattern_shape");
    expect(links?.count).toBe("0");
    await rows(`DELETE FROM shape_pattern WHERE shape_hash = '${"1".repeat(64)}'`);
    const [third] = await insertShape("4".repeat(64));
    expect(third?.shape_no).toBeGreaterThan(second?.shape_no ?? 0);
    await rows("DELETE FROM shape_pattern");
  });

  it("keeps the shape epoch registry append only, in rising order", async () => {
    await rows("INSERT INTO shape_registry (epoch, note) VALUES (2, 'test epoch two')");
    const refused = [
      "UPDATE shape_registry SET note = 'changed' WHERE epoch = 2",
      "DELETE FROM shape_registry WHERE epoch = 2",
      "TRUNCATE shape_registry",
      "INSERT INTO shape_registry (epoch, note) VALUES (5, 'five'), (4, 'four')",
    ];
    for (const statement of refused) {
      await expect(rows(statement)).rejects.toMatchObject({
        code: "23001",
        message: expect.stringContaining("shape_registry"),
      });
    }
    const epochs = await rows<{ epoch: number; note: string }>(
      "SELECT epoch, note FROM shape_registry ORDER BY epoch",
    );
    expect(epochs.map((row) => row.epoch)).toEqual([1, 2]);
    expect(epochs[1]?.note).toBe("test epoch two");
  });

  it("stores a track stub per shape end, M from the end vertex, and refuses broken stubs (D-055)", async () => {
    const [shape] = await rows<{ shape_no: number }>(
      `INSERT INTO shape_pattern (shape_hash, geom, length_m, stop_arc_m, method, qa_status,
         source_note, licence)
       VALUES ('${"6".repeat(64)}',
         ST_GeomFromText('LINESTRING ZM (13 52 30 0, 13.001 52 31 68.6)', 4326), 68.6,
         '{0,68.6}', 'motis', 'pass', 'OpenStreetMap contributors', 'ODbL-1.0')
       RETURNING shape_no`,
    );
    const shapeNo = shape?.shape_no ?? 0;
    const stub = (
      side: string,
      overrides: Partial<Record<"geom" | "length" | "end" | "version" | "licence", string>> = {},
    ) =>
      rows(
        `INSERT INTO shape_stub (shape_no, side, geom, length_m, end_reason, stub_version,
           source_note, licence)
         VALUES (${shapeNo}, '${side}',
           ${overrides.geom ?? "ST_GeomFromText('LINESTRING ZM (13 52 30 0, 12.999 52 30 68.6)', 4326)"},
           ${overrides.length ?? "68.6"}, '${overrides.end ?? "buffer"}', ${overrides.version ?? "1"},
           'OpenStreetMap contributors', '${overrides.licence ?? "ODbL-1.0"}')`,
      );
    await stub("before");
    await stub("after", { end: "limit" });
    await expect(stub("before")).rejects.toMatchObject({ constraint: "shape_stub_pkey" });
    await expect(stub("middle")).rejects.toMatchObject({ constraint: "shape_stub_side_known" });
    await rows("DELETE FROM shape_stub");
    const refused: [Parameters<typeof stub>[1], string][] = [
      [{ end: "no_track" }, "shape_stub_end_known"],
      [
        { length: "0", geom: "ST_GeomFromText('LINESTRING ZM (13 52 30 0, 13 52 30 0)', 4326)" },
        "shape_stub_geom_valid",
      ],
      [
        { geom: "ST_GeomFromText('LINESTRING ZM (13 52 30 5, 12.999 52 30 73.6)', 4326)" },
        "shape_stub_geom_valid",
      ],
      [{ length: "60" }, "shape_stub_geom_valid"],
      [
        {
          geom: "ST_GeomFromText('LINESTRING ZM (13 52 30 0, 12.998 52 30 70, 12.999 52 30 68.6)', 4326)",
        },
        "shape_stub_geom_valid",
      ],
      [
        {
          geom: "ST_GeomFromText('LINESTRING ZM (13 52 30 0, 13 52 30 0, 12.999 52 30 68.6)', 4326)",
        },
        "shape_stub_geom_valid",
      ],
      [
        {
          length: "401",
          geom: "ST_GeomFromText('LINESTRING ZM (13 52 30 0, 12.994 52 30 401)', 4326)",
        },
        "shape_stub_length_range",
      ],
      [{ version: "0" }, "shape_stub_version_positive"],
      [{ licence: " " }, "shape_stub_licence_not_blank"],
    ];
    for (const [overrides, constraint] of refused) {
      await expect(stub("before", overrides)).rejects.toMatchObject({ constraint });
    }
    await expect(
      rows(
        `INSERT INTO shape_stub (shape_no, side, geom, length_m, end_reason, stub_version,
           source_note, licence)
         VALUES (2147483000, 'before',
           ST_GeomFromText('LINESTRING ZM (13 52 30 0, 12.999 52 30 68.6)', 4326), 68.6,
           'buffer', 1, 'OpenStreetMap contributors', 'ODbL-1.0')`,
      ),
    ).rejects.toMatchObject({ constraint: "shape_stub_shape_no_fkey" });
    await stub("after");
    await rows(`DELETE FROM shape_pattern WHERE shape_no = ${shapeNo}`);
    const [left] = await rows<{ count: string }>("SELECT count(*) FROM shape_stub");
    expect(left?.count).toBe("0");
  });

  it("seeds attribution holders per source and refuses holders that break the rules", async () => {
    const holders = await rows<{ source_id: string; name: string; role: string }>(
      `SELECT source_id, name, role FROM source_holder
        WHERE source_id IN ('delfi-gtfs-rt', 'gtfsde-rt') ORDER BY source_id, position`,
    );
    expect(holders).toEqual([
      { source_id: "delfi-gtfs-rt", name: "DELFI e.V.", role: "publisher" },
      { source_id: "delfi-gtfs-rt", name: "traines.eu", role: "mirror" },
      { source_id: "gtfsde-rt", name: "DELFI e.V.", role: "publisher" },
      { source_id: "gtfsde-rt", name: "GTFS.de", role: "aggregator" },
    ]);
    const insert = (values: string) =>
      rows(`INSERT INTO source_holder (source_id, position, name, role, url) VALUES (${values})`);
    const cases: [() => Promise<unknown>, string][] = [
      [() => insert("'test-holder', 0, 'X', 'owner', NULL"), "source_holder_role_known"],
      [
        () => insert("'test-holder', 0, 'X', 'publisher', 'http://example.org/'"),
        "source_holder_url_https",
      ],
      [
        () => insert("'test-holder', 0, 'X', 'publisher', 'https://user@example.org/'"),
        "source_holder_url_https",
      ],
      [() => insert("'test-holder', 0, ' ', 'publisher', NULL"), "source_holder_name_not_blank"],
      [() => insert("'Bad Id', 0, 'X', 'publisher', NULL"), "source_holder_source_id_format"],
    ];
    for (const [attempt, constraint] of cases) {
      await expect(attempt()).rejects.toMatchObject({ constraint });
    }
  });

  it("refuses display names and products that break the rules", async () => {
    await seedSourceAndRun("test-display");
    const placeId = "0b7e6c1a-3f2d-5a4b-8c9d-1e2f3a4b5c70";
    await rows(
      `INSERT INTO stop_place (stop_place_id, name, name_source_id)
       VALUES ('${placeId}', 'Hauptbahnhof', 'test-display')`,
    );
    await rows(
      `INSERT INTO stop_place_display_name (stop_place_id, name, source_id, rule)
       VALUES ('${placeId}', 'Stuttgart Hbf', 'test-display', 'eva:town-missing')`,
    );
    const cases: [() => Promise<unknown>, string][] = [
      [
        () =>
          rows(`UPDATE stop_place_display_name SET name = ' ' WHERE stop_place_id = '${placeId}'`),
        "stop_place_display_name_not_blank",
      ],
      [
        () =>
          rows(
            `UPDATE stop_place_display_name SET rule = 'Bad' WHERE stop_place_id = '${placeId}'`,
          ),
        "stop_place_display_name_rule_format",
      ],
      [
        () =>
          rows(
            `INSERT INTO trip_product (feed_version_id, trip_key, product, source_id, rule)
             VALUES (999999, 't1', 'ICE', 'test-display', 'gtfsde:trip')`,
          ),
        "trip_product_trip_fkey",
      ],
    ];
    for (const [attempt, constraint] of cases) {
      await expect(attempt()).rejects.toMatchObject({ constraint });
    }
    await rows(`DELETE FROM stop_place WHERE stop_place_id = '${placeId}'`);
    const [left] = await rows<{ count: string }>("SELECT count(*) FROM stop_place_display_name");
    expect(left?.count).toBe("0");
  });

  it("stores station tiers per feed version and refuses rows that break the rules", async () => {
    const runId = await seedSourceAndRun("test-tiers");
    const raw = await db
      .insertInto("raw_object")
      .values({
        ...rawObject("test-tiers", runId, "inputs/delfi/2026-11-02/delfi-gtfs.zip"),
        content_type: "application/zip",
      })
      .returning("raw_object_id")
      .executeTakeFirstOrThrow();
    const version = await db
      .insertInto("feed_version")
      .values({
        source_id: "test-tiers",
        raw_object_id: raw.raw_object_id,
        published_on: "2026-11-02",
        sha256: "b".repeat(64),
        category_codes: ["hsr"],
        ingest_run_id: runId,
      })
      .returning("feed_version_id")
      .executeTakeFirstOrThrow();
    const v = version.feed_version_id;
    const placeId = "0b7e6c1a-3f2d-5a4b-8c9d-1e2f3a4b5c71";
    await rows(
      `INSERT INTO stop_place (stop_place_id, name, name_source_id)
       VALUES ('${placeId}', 'Leipzig Hbf', 'test-tiers')`,
    );
    await rows(
      `INSERT INTO station_tier (feed_version_id, station_id, service_date, name, geom, land_code,
         eva, member_ids, tier, rule_tier, decided_by, decided_source_id, trains, long_distance,
         stada_number, stada_match, stada_price_class, stada_category, stada_sha256, rule_version)
       VALUES (${v}, '${placeId}', '2026-11-04', 'Leipzig Hbf',
         ST_SetSRID(ST_MakePoint(12.38206, 51.34547), 4326), 'DE-SN', 8010205,
         ARRAY['${placeId}']::uuid[], 1, 1, 'stada_price_class', 'test-tiers', 526, 109,
         3631, 'eva', 1, 1, '${sha}', 'a4-rule-a-grid-1')`,
    );
    const where = `WHERE feed_version_id = ${v}`;
    const cases: [string, string][] = [
      [`UPDATE station_tier SET tier = 0, rule_tier = 0 ${where}`, "station_tier_tier_range"],
      [`UPDATE station_tier SET decided_by = 'grid' ${where}`, "station_tier_grid_only_promotes"],
      [
        `UPDATE station_tier SET tier = 1, rule_tier = 2 ${where}`,
        "station_tier_grid_only_promotes",
      ],
      [`UPDATE station_tier SET decided_by = 'busy' ${where}`, "station_tier_decided_by_known"],
      [
        `UPDATE station_tier SET stada_number = NULL, stada_price_class = NULL,
           stada_category = NULL ${where}`,
        "station_tier_stada_decides_with_price_class",
      ],
      [`UPDATE station_tier SET stada_price_class = 8 ${where}`, "station_tier_stada_complete"],
      [`UPDATE station_tier SET stada_match = 'name' ${where}`, "station_tier_stada_match_known"],
      [`UPDATE station_tier SET stada_match = NULL ${where}`, "station_tier_stada_match_known"],
      [`UPDATE station_tier SET stada_number = NULL ${where}`, "station_tier_stada_complete"],
      [`UPDATE station_tier SET stada_sha256 = NULL ${where}`, "station_tier_stada_complete"],
      [
        `UPDATE station_tier SET stada_number = NULL, stada_price_class = NULL, stada_category = NULL,
           decided_by = 'trains', stada_sha256 = NULL, stada_observed_at = now() ${where}`,
        "station_tier_stada_complete",
      ],
      [`UPDATE station_tier SET long_distance = 600 ${where}`, "station_tier_counts"],
      [
        `UPDATE station_tier SET member_ids = ARRAY['00000000-0000-5000-8000-000000000001']::uuid[]
         ${where}`,
        "station_tier_members_hold_station",
      ],
      [
        `INSERT INTO station_tier SELECT 999999, station_id, service_date, name, geom, land_code, eva,
           dhid, member_ids, tier, rule_tier, decided_by, decided_source_id, trains, long_distance,
           stada_number, stada_match, stada_price_class, stada_category, stada_sha256, stada_observed_at,
           rule_version, built_at
           FROM station_tier ${where}`,
        "station_tier_feed_version_id_fkey",
      ],
    ];
    for (const [statement, constraint] of cases) {
      await expect(rows(statement)).rejects.toMatchObject({ constraint });
    }
    await rows(`DELETE FROM feed_version ${where}`);
    const [left] = await rows<{ count: string }>("SELECT count(*) FROM station_tier");
    expect(left?.count).toBe("0");
    await rows(`DELETE FROM raw_object WHERE raw_object_id = '${raw.raw_object_id}'`);
    await rows(`DELETE FROM stop_place WHERE stop_place_id = '${placeId}'`);
  });

  it("stores warn cells and weather sites per stop place and refuses rows that break the rules", async () => {
    const runId = await seedSourceAndRun("test-areas");
    const raw = await db
      .insertInto("raw_object")
      .values({
        ...rawObject("test-areas", runId, "inputs/delfi/2026-11-09/delfi-gtfs.zip"),
        content_type: "application/zip",
      })
      .returning("raw_object_id")
      .executeTakeFirstOrThrow();
    const version = await db
      .insertInto("feed_version")
      .values({
        source_id: "test-areas",
        raw_object_id: raw.raw_object_id,
        published_on: "2026-11-09",
        sha256: "c".repeat(64),
        category_codes: ["rfast"],
        ingest_run_id: runId,
      })
      .returning("feed_version_id")
      .executeTakeFirstOrThrow();
    const v = version.feed_version_id;
    const placeId = "5a3c2b1d-0e9f-5a8b-9c7d-6e5f4a3b2c1d";
    await rows(
      `INSERT INTO stop_place (stop_place_id, name, name_source_id)
       VALUES ('${placeId}', 'Saarlouis Hbf', 'test-areas')`,
    );
    await rows(
      `INSERT INTO area (area_kind, area_id, name, cell_type, land_code, ags, county_id, geom,
         geometry_credit, geometry_licence, outline_drawable, source_id, release_date,
         source_sha256)
       VALUES ('municipality', 810044115, 'Stadt Saarlouis', 8, 'DE-SL', '10044115', '10044',
         ST_Multi(ST_MakeEnvelope(6.70, 49.30, 6.80, 49.36, 4326)),
         '© GeoBasis-DE / BKG 2021 (Daten modifiziert)', 'DL-DE-BY-2.0', true, 'test-areas',
         '2026-11-12', '${sha}')`,
    );
    await rows(
      `INSERT INTO area_place (feed_version_id, stop_place_id, area_kind, area_id, relation,
         cells_covering, distance_m, border_m)
       VALUES (${v}, '${placeId}', 'municipality', 810044115, 'inside', 1, 0, 1250.5)`,
    );
    await rows(
      `INSERT INTO weather_site (site_id, name, state_name, land_code, geom, height_m, source_id)
       VALUES (460, 'Berus', 'Saarland', 'DE-SL', ST_SetSRID(ST_MakePoint(6.6868, 49.2641), 4326),
         362, 'test-areas')`,
    );
    await rows(
      `INSERT INTO weather_site_product (site_id, parameter_group, resolution, first_date,
         last_date, released, active, release_date, source_url, source_sha256)
       VALUES (460, 'temperature', '10_minutes', '1993-09-30', '2026-11-12', true, true,
         '2026-11-12', 'https://opendata.dwd.de/climate_environment/CDC/', '${sha}')`,
    );
    await rows(
      `INSERT INTO stop_place_weather_site (feed_version_id, stop_place_id, parameter_group,
         resolution, site_id, distance_m, nearest_site_id, limit_m, height_diff_m, band_site_id,
         band_distance_m, band_height_diff_m)
       VALUES (${v}, '${placeId}', 'temperature', '10_minutes', 460, 8900, 460, 30000, 177, 460,
         8900, 177)`,
    );
    await rows(
      `INSERT INTO stop_place_height (feed_version_id, stop_place_id, height_m, elevation_source,
         elevation_sha256)
       VALUES (${v}, '${placeId}', 185, 'mapterhorn-z12', '${sha}')`,
    );
    const area = "WHERE area_kind = 'municipality' AND area_id = 810044115";
    const place = `WHERE feed_version_id = ${v}`;
    const cases: [string, string][] = [
      [`UPDATE area SET area_id = 110044115 ${area}`, "area_id_rule"],
      [`UPDATE area SET area_kind = 'land', ags = NULL, county_id = NULL ${area}`, "area_id_rule"],
      [`UPDATE area SET area_kind = 'county' ${area}`, "area_ags_only_municipal"],
      [
        `UPDATE area SET area_kind = 'district', area_id = 910000000, ags = NULL, county_id = NULL ${area}`,
        "area_kind_known",
      ],
      [`UPDATE area SET ags = '1004411' ${area}`, "area_ags_format"],
      [`UPDATE area SET min_height_m = 300, max_height_m = 200 ${area}`, "area_heights_order"],
      [`UPDATE area SET land_code = 'foreign' ${area}`, "area_land_german"],
      [`UPDATE area SET land_code = NULL ${area}`, "area_land_present"],
      [`UPDATE area SET geometry_credit = ' ' ${area}`, "area_geometry_credit_not_blank"],
      [`UPDATE area SET source_sha256 = 'x' ${area}`, "area_source_sha256_hex"],
      [`UPDATE area SET geometry_licence = 'no licence' ${area}`, "area_geometry_licence_format"],
      [`UPDATE area SET geometry_licence = NULL ${area}`, "area_outline_drawable_rule"],
      [`UPDATE area SET geometry_licence = 'ODbL-1.0' ${area}`, "area_outline_drawable_rule"],
      [
        `UPDATE area SET geom = ST_Multi(ST_GeomFromText(
           'POLYGON((6.7 49.3, 6.8 49.36, 6.8 49.3, 6.7 49.36, 6.7 49.3))', 4326)) ${area}`,
        "area_geom_valid",
      ],
      [`UPDATE area_place SET relation = 'guess' ${place}`, "area_place_relation_known"],
      [
        `UPDATE area_place SET area_kind = 'coast', area_id = 501000002 ${place}`,
        "area_place_kind_placed",
      ],
      [`UPDATE area_place SET cells_covering = 0 ${place}`, "area_place_relation_rule"],
      [`UPDATE area_place SET relation = 'nearest' ${place}`, "area_place_relation_rule"],
      [
        `UPDATE area_place SET relation = 'nearest', cells_covering = 0, distance_m = 600,
           border_m = 600 ${place}`,
        "area_place_relation_rule",
      ],
      [
        `UPDATE area_place SET relation = 'near', distance_m = 300, border_m = 300 ${place}`,
        "area_place_relation_rule",
      ],
      [
        `INSERT INTO area_place SELECT feed_version_id, stop_place_id, area_kind, 810044116, relation,
           cells_covering, distance_m, border_m FROM area_place ${place}`,
        "area_place_one_cell_idx",
      ],
      [`UPDATE area_place SET border_m = -1 ${place}`, "area_place_distances_non_negative"],
      [`UPDATE area_place SET area_id = 810044116 ${place}`, "area_place_area_fkey"],
      [`UPDATE weather_site SET site_id = 0 WHERE site_id = 460`, "weather_site_id_range"],
      [
        `UPDATE weather_site_product SET released = false WHERE site_id = 460`,
        "weather_site_product_active_released",
      ],
      [
        `UPDATE weather_site_product SET parameter_group = 'snow' WHERE site_id = 460`,
        "weather_site_product_group_known",
      ],
      [
        `UPDATE weather_site_product SET first_date = '2027-01-01' WHERE site_id = 460`,
        "weather_site_product_dates_order",
      ],
      [
        `UPDATE stop_place_weather_site SET site_id = NULL, height_diff_m = NULL ${place}`,
        "stop_place_weather_site_limit_rule",
      ],
      [
        `UPDATE stop_place_weather_site SET distance_m = 40000, band_site_id = NULL,
           band_distance_m = NULL, band_height_diff_m = NULL ${place}`,
        "stop_place_weather_site_limit_rule",
      ],
      [
        `UPDATE stop_place_weather_site SET site_id = 461 ${place}`,
        "stop_place_weather_site_site_is_nearest",
      ],
      [
        `UPDATE stop_place_weather_site SET site_id = NULL ${place}`,
        "stop_place_weather_site_height_rule",
      ],
      [
        `UPDATE stop_place_weather_site SET band_distance_m = NULL ${place}`,
        "stop_place_weather_site_band_complete",
      ],
      [
        `UPDATE stop_place_weather_site SET band_height_diff_m = 400 ${place}`,
        "stop_place_weather_site_band_rule",
      ],
      [
        `UPDATE stop_place_weather_site SET band_distance_m = 8000 ${place}`,
        "stop_place_weather_site_band_rule",
      ],
      [
        `UPDATE stop_place_weather_site SET band_site_id = 999 ${place}`,
        "stop_place_weather_site_band_fkey",
      ],
      [`UPDATE stop_place_height SET height_m = 9000 ${place}`, "stop_place_height_range"],
      [
        `UPDATE stop_place_height SET elevation_source = '' ${place}`,
        "stop_place_height_source_not_blank",
      ],
      [
        `UPDATE stop_place_height SET elevation_sha256 = 'x' ${place}`,
        "stop_place_height_sha256_hex",
      ],
      [
        `UPDATE stop_place_weather_site SET resolution = 'hourly' ${place}`,
        "stop_place_weather_site_nearest_fkey",
      ],
    ];
    for (const [statement, constraint] of cases) {
      await expect(rows(statement)).rejects.toMatchObject({ constraint });
    }
    await rows(`DELETE FROM feed_version ${place}`);
    const [left] = await rows<{ count: string }>(
      `SELECT (SELECT count(*) FROM area_place) + (SELECT count(*) FROM stop_place_weather_site)
         + (SELECT count(*) FROM stop_place_height) AS count`,
    );
    expect(left?.count).toBe("0");
    await rows("DELETE FROM weather_site");
    const [products] = await rows<{ count: string }>("SELECT count(*) FROM weather_site_product");
    expect(products?.count).toBe("0");
    await rows("DELETE FROM area");
    await rows(`DELETE FROM raw_object WHERE raw_object_id = '${raw.raw_object_id}'`);
    await rows(`DELETE FROM stop_place WHERE stop_place_id = '${placeId}'`);
  });

  it("stores warning versions, texts and cells and refuses rows that break the rules", async () => {
    const runId = await seedSourceAndRun("test-warnings");
    const raw = await db
      .insertInto("raw_object")
      .values({
        ...rawObject("test-warnings", runId, "test-warnings/2026-11-12/day/00000"),
        content_type: "application/zip",
      })
      .returning("raw_object_id")
      .executeTakeFirstOrThrow();
    const id = "6f1a2b3c-4d5e-5f60-8a7b-1c2d3e4f5a6b";
    const police = "6f1a2b3c-4d5e-5f60-8a7b-1c2d3e4f5a6c";
    const insertVersion = (versionId: string, feed: string, isPolice: boolean, display: string) =>
      rows(
        `INSERT INTO warning_version (warning_version_id, feed, source_id, message_id, variant, msg_type,
           police, display, licence, attribution, known_at, last_seen_at, first_raw_object_id, producer)
         VALUES ('${versionId}', '${feed}', 'test-warnings', '${versionId}', '0123456789abcdef', 'Alert',
           ${isPolice}, '${display}', 'CC-BY-4.0', 'Source: Deutscher Wetterdienst', '2026-11-12T19:00:00Z',
           '2026-11-12T20:00:00Z', '${raw.raw_object_id}', 'signals.warnings@1')`,
      );
    await insertVersion(id, "dwd_cap", false, "show");
    await insertVersion(police, "nina_police", true, "facts_link");
    await rows(
      `INSERT INTO warning_text (warning_version_id, language, text_variant, source_id, headline,
         police, known_at, last_seen_at, first_raw_object_id)
       VALUES ('${id}', 'de-DE', 'fedcba9876543210', 'test-warnings', 'Amtliche WARNUNG vor STURMBÖEN',
         false, '2026-11-12T19:00:00Z', '2026-11-12T20:00:00Z', '${raw.raw_object_id}')`,
    );
    await rows(
      `INSERT INTO warning_area (warning_version_id, area_kind, area_id, altitude_ft, ceiling_ft)
       VALUES ('${id}', 'municipality', 810044115, 0, 9842.5197)`,
    );
    await rows(
      `INSERT INTO warning_gap (warning_version_id, closed_at, reopened_at, closed_reason)
       VALUES ('${id}', '2026-11-12T19:10:00Z', '2026-11-12T19:15:00Z', 'vanished')`,
    );
    await expect(
      rows(
        `INSERT INTO warning_area (warning_version_id, area_kind, area_id) VALUES ('${police}', 'municipality', 810044115)`,
      ),
    ).rejects.toThrow(/never joined to places/);
    const version = `WHERE warning_version_id = '${id}'`;
    const cases: [string, string][] = [
      [`UPDATE warning_version SET feed = 'rss' ${version}`, "warning_version_feed_known"],
      [
        `UPDATE warning_version SET message_id = ' ' ${version}`,
        "warning_version_message_id_not_blank",
      ],
      [`UPDATE warning_version SET variant = 'abc' ${version}`, "warning_version_variant_format"],
      [
        `UPDATE warning_version SET msg_type = 'alert' ${version}`,
        "warning_version_msg_type_known",
      ],
      [`UPDATE warning_version SET police = true ${version}`, "warning_version_police_feed"],
      [`UPDATE warning_version SET display = 'shown' ${version}`, "warning_version_display_known"],
      [
        `UPDATE warning_version SET display = 'show' WHERE warning_version_id = '${police}'`,
        "warning_version_police_not_shown",
      ],
      [
        `UPDATE warning_version SET attribution = ' ' ${version}`,
        "warning_version_attribution_not_blank",
      ],
      [
        `UPDATE warning_version SET geom = ST_SetSRID(ST_MakePoint(7, 50), 4326) ${version}`,
        "warning_version_geom_lhp_only",
      ],
      [
        `UPDATE warning_version SET source_updated_at = '2026-11-12T19:00:00Z' ${version}`,
        "warning_version_source_updated_lhp_only",
      ],
      [
        `UPDATE warning_version SET last_seen_at = '2026-11-12T18:00:00Z' ${version}`,
        "warning_version_seen_order",
      ],
      [
        `UPDATE warning_version SET closed_at = '2026-11-12T21:00:00Z' ${version}`,
        "warning_version_closed_complete",
      ],
      [
        `UPDATE warning_version SET closed_at = '2026-11-12T18:00:00Z', closed_reason = 'vanished' ${version}`,
        "warning_version_closed_after_known",
      ],
      [
        `UPDATE warning_version SET closed_at = '2026-11-12T21:00:00Z', closed_reason = 'gone' ${version}`,
        "warning_version_closed_reason_known",
      ],
      [
        `UPDATE warning_version SET closed_at = '2026-11-12T21:00:00Z', closed_reason = 'updated' ${version}`,
        "warning_version_closed_by_rule",
      ],
      [
        `UPDATE warning_version SET closed_at = '2026-11-12T21:00:00Z', closed_reason = 'vanished',
           closed_by = 'x' ${version}`,
        "warning_version_closed_by_rule",
      ],
      [
        `UPDATE warning_version SET producer = 'warnings' ${version}`,
        "warning_version_producer_format",
      ],
      [
        `INSERT INTO warning_version SELECT * FROM warning_version ${version}`,
        "warning_version_pkey",
      ],
      [`UPDATE warning_text SET language = '' ${version}`, "warning_text_language_not_blank"],
      [`UPDATE warning_text SET text_variant = 'x' ${version}`, "warning_text_variant_format"],
      [`UPDATE warning_text SET police = true ${version}`, "warning_text_police_expires"],
      [
        `UPDATE warning_text SET delete_after = '2026-12-12T19:00:00Z' ${version}`,
        "warning_text_police_expires",
      ],
      [
        `UPDATE warning_text SET last_seen_at = '2026-11-12T18:00:00Z' ${version}`,
        "warning_text_seen_order",
      ],
      [
        `UPDATE warning_text SET closed_at = '2026-11-12T19:00:00Z' ${version}`,
        "warning_text_closed_after_known",
      ],
      [
        `UPDATE warning_text SET police = true, delete_after = '2026-12-12T19:00:00Z' ${version}`,
        "warning_text_version_fkey",
      ],
      [`UPDATE warning_area SET area_kind = 'district' ${version}`, "warning_area_kind_known"],
      [`UPDATE warning_area SET altitude_ft = 10000 ${version}`, "warning_area_limits_order"],
      [`UPDATE warning_gap SET closed_reason = 'updated' ${version}`, "warning_gap_reason_known"],
      [
        `UPDATE warning_gap SET reopened_at = '2026-11-12T19:05:00Z' ${version}`,
        "warning_gap_order",
      ],
    ];
    for (const [statement, constraint] of cases) {
      await expect(rows(statement)).rejects.toMatchObject({ constraint });
    }
    await rows(`DELETE FROM warning_version WHERE warning_version_id IN ('${id}', '${police}')`);
    const [left] = await rows<{ count: string }>(
      `SELECT (SELECT count(*) FROM warning_text) + (SELECT count(*) FROM warning_area)
         + (SELECT count(*) FROM warning_gap) AS count`,
    );
    expect(left?.count).toBe("0");
    await rows(`DELETE FROM raw_object WHERE raw_object_id = '${raw.raw_object_id}'`);
  });

  it("stores place aliases and regions and refuses rows that break the rules", async () => {
    await seedSourceAndRun("test-aliases");
    await rows(
      `INSERT INTO place_alias (alias_folded, language, target_kind, target_id, alias, status,
         ambiguity, alias_rank, source_item, source_field, source_text, source_id, licence,
         input_file, input_sha256, release_date)
       VALUES ('akwizgran', 'pl', 'town', '05334002', 'Akwizgran', 'kept', NULL, 1, 'Q1017',
         'label', 'Akwizgran', 'test-aliases', 'CC0-1.0', 'names-05.json', '${sha}', '2026-11-13')`,
    );
    await rows(
      `INSERT INTO place_region (region_id, name_de, name_en, name_pl, land_code, county_ids,
         municipality_ags, extent, source_id, licence, input_file, input_sha256, release_date)
       VALUES ('Q10562', 'Oberbayern', 'Upper Bavaria', 'Górna Bawaria', 'DE-BY',
         ARRAY['09162', '09173'], ARRAY[]::text[], 'member_units', 'test-aliases', 'CC0-1.0',
         'region-items.json', '${sha}', '2026-11-13')`,
    );
    const alias = "WHERE alias_folded = 'akwizgran'";
    const region = "WHERE region_id = 'Q10562'";
    const cases: [string, string][] = [
      [`UPDATE place_alias SET alias_folded = 'Akwizgran' ${alias}`, "place_alias_folded_form"],
      [`UPDATE place_alias SET alias_folded = ' akwizgran' ${alias}`, "place_alias_folded_form"],
      [`UPDATE place_alias SET alias = ' ' ${alias}`, "place_alias_alias_not_blank"],
      [`UPDATE place_alias SET language = 'fr' ${alias}`, "place_alias_language_known"],
      [`UPDATE place_alias SET target_id = '5334002' ${alias}`, "place_alias_target_rule"],
      [`UPDATE place_alias SET target_kind = 'land' ${alias}`, "place_alias_target_rule"],
      [`UPDATE place_alias SET target_kind = 'county' ${alias}`, "place_alias_target_rule"],
      [`UPDATE place_alias SET status = 'ambiguous' ${alias}`, "place_alias_status_rule"],
      [`UPDATE place_alias SET ambiguity = 'shared' ${alias}`, "place_alias_status_rule"],
      [`UPDATE place_alias SET alias_rank = 0 ${alias}`, "place_alias_rank_positive"],
      [`UPDATE place_alias SET source_item = 'P439' ${alias}`, "place_alias_source_item_format"],
      [
        `UPDATE place_alias SET source_field = 'sitelink' ${alias}`,
        "place_alias_source_field_known",
      ],
      [`UPDATE place_alias SET licence = 'no licence' ${alias}`, "place_alias_licence_format"],
      [`UPDATE place_alias SET input_file = '../x.json' ${alias}`, "place_alias_input_file_format"],
      [`UPDATE place_alias SET input_sha256 = 'x' ${alias}`, "place_alias_input_sha256_hex"],
      [`UPDATE place_alias SET source_id = 'nobody' ${alias}`, "place_alias_source_id_fkey"],
      [`INSERT INTO place_alias SELECT * FROM place_alias ${alias}`, "place_alias_pkey"],
      [`UPDATE place_region SET region_id = 'Oberbayern' ${region}`, "place_region_id_format"],
      [`UPDATE place_region SET name_en = ' ' ${region}`, "place_region_names_not_blank"],
      [`UPDATE place_region SET land_code = 'foreign' ${region}`, "place_region_land_german"],
      [
        `UPDATE place_region SET county_ids = ARRAY[]::text[] ${region}`,
        "place_region_members_present",
      ],
      [
        `UPDATE place_region SET county_ids = ARRAY['0916'] ${region}`,
        "place_region_county_ids_format",
      ],
      [
        `UPDATE place_region SET municipality_ags = ARRAY['0916200'] ${region}`,
        "place_region_ags_format",
      ],
      [`UPDATE place_region SET licence = '' ${region}`, "place_region_licence_format"],
      [`UPDATE place_region SET extent = 'county_name' ${region}`, "place_region_extent_rule"],
      [`UPDATE place_region SET extent = 'guess' ${region}`, "place_region_extent_rule"],
      [
        `UPDATE place_alias SET source_field = 'nickname' ${alias}`,
        "place_alias_source_field_known",
      ],
      [`UPDATE place_region SET input_file = 'x' ${region}`, "place_region_input_file_format"],
      [`UPDATE place_region SET input_sha256 = 'x' ${region}`, "place_region_input_sha256_hex"],
      [`UPDATE place_region SET land_code = 'DE-XX' ${region}`, "place_region_land_code_fkey"],
    ];
    for (const [statement, constraint] of cases) {
      await expect(rows(statement)).rejects.toMatchObject({ constraint });
    }
    await rows(
      `UPDATE place_alias SET status = 'ambiguous', ambiguity = 'names_another_place' ${alias}`,
    );
    await rows("DELETE FROM place_alias");
    await rows("DELETE FROM place_region");
  });

  it("stores weather history per site and hour and refuses rows that break the rules", async () => {
    await rows(
      `INSERT INTO source (source_id, name, licence, attribution)
       VALUES ('test-weather', 'Test DWD observations', 'CC-BY-4.0', 'Deutscher Wetterdienst')`,
    );
    const [file] = await rows<{ file_id: number }>(
      `INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes, fetched_at,
         member, first_at, last_at, rows_in_file, missing_in_file, periods_listed, produced_at,
         producer)
       VALUES ('test-weather', 'temperature', 1072,
         'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/hourly/air_temperature/recent/stundenwerte_TU_01072_akt.zip',
         '${sha}', 633645, '2026-11-12 20:05+00', 'produkt_tu_stunde_20250511_20261111_01072.txt',
         '2025-05-11 00:00+00', '2026-11-11 23:00+00', 13200, 0, true, '2026-11-13 00:16+00',
         'gerlines-weather.obs@1')
       RETURNING file_id`,
    );
    const id = file?.file_id;
    await rows(
      `INSERT INTO weather_obs_hour (site_id, obs_hour, temperature_c, temperature_qn,
         temperature_file_id, temperature_produced_at, producer)
       VALUES (1072, '2025-11-20 12:00+00', 5.9, 3, ${id}, '2026-11-13 00:16+00',
         'gerlines-weather.obs@1')`,
    );
    await rows(
      `INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes, fetched_at,
         member, first_at, last_at, rows_in_file, missing_in_file, periods_listed, produced_at,
         producer)
       VALUES ('test-weather', 'snow_depth', 5426,
         'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/daily/more_precip/recent/tageswerte_RR_05426_akt.zip',
         '${sha}', 10000, '2026-11-12 20:05+00', 'produkt_nieder_tag_20250511_20261111_05426.txt',
         '2025-05-11 06:00+00', '2026-11-11 06:00+00', 550, 280, true, '2026-11-13 00:16+00',
         'gerlines-weather.obs@1')`,
    );
    await rows(
      `INSERT INTO weather_obs_day (site_id, obs_date, snow_depth_cm, snow_depth_qn,
         snow_depth_file_id, snow_depth_produced_at, producer)
       SELECT 5426, '2026-01-04', 5, 3, file_id, '2026-11-13 00:16+00', 'gerlines-weather.obs@1'
         FROM weather_obs_file WHERE product = 'snow_depth'`,
    );
    await rows(
      `INSERT INTO weather_obs_period (file_id, first_date, last_date)
       VALUES (${id}, '2005-07-01', '2026-11-11')`,
    );
    const hour = "WHERE site_id = 1072";
    const fileRow = `WHERE file_id = ${id}`;
    const cases: [string, string][] = [
      [
        `UPDATE weather_obs_hour SET temperature_c = -999 ${hour}`,
        "weather_obs_hour_temperature_range",
      ],
      [
        `UPDATE weather_obs_hour SET precipitation_mm = -999, precipitation_file_id = ${id}, precipitation_produced_at = now() ${hour}`,
        "weather_obs_hour_precipitation_range",
      ],
      [
        `UPDATE weather_obs_hour SET gust_m_s = 150, gust_file_id = ${id}, gust_produced_at = now() ${hour}`,
        "weather_obs_hour_gust_range",
      ],
      [`UPDATE weather_obs_hour SET temperature_qn = 0 ${hour}`, "weather_obs_hour_quality_known"],
      [
        `UPDATE weather_obs_hour SET obs_hour = obs_hour + interval '30 minutes' ${hour}`,
        "weather_obs_hour_whole_hour",
      ],
      [
        `UPDATE weather_obs_hour SET temperature_file_id = NULL ${hour}`,
        "weather_obs_hour_from_a_file",
      ],
      [
        `UPDATE weather_obs_hour SET precipitation_mm = 0.4 ${hour}`,
        "weather_obs_hour_precipitation_from_file",
      ],
      [`UPDATE weather_obs_hour SET gust_qn = 3 ${hour}`, "weather_obs_hour_gust_from_file"],
      [
        `UPDATE weather_obs_hour SET temperature_produced_at = NULL ${hour}`,
        "weather_obs_hour_temperature_from_file",
      ],
      [
        `UPDATE weather_obs_period SET last_date = '2000-01-01' WHERE file_id = ${id}`,
        "weather_obs_period_order",
      ],
      [`UPDATE weather_obs_hour SET site_id = 0 ${hour}`, "weather_obs_hour_site_range"],
      [
        `UPDATE weather_obs_hour SET producer = 'loader' ${hour}`,
        "weather_obs_hour_producer_format",
      ],
      [`UPDATE weather_obs_day SET snow_depth_cm = -999`, "weather_obs_day_snow_depth_range"],
      [`UPDATE weather_obs_day SET snow_depth_qn = 11`, "weather_obs_day_quality_known"],
      [
        `UPDATE weather_obs_day SET snow_depth_file_id = 999999`,
        "weather_obs_day_snow_depth_file_id_fkey",
      ],
      [`UPDATE weather_obs_file SET product = 'wind' ${fileRow}`, "weather_obs_file_product_known"],
      [
        `UPDATE weather_obs_file SET url = 'http://opendata.dwd.de/x' ${fileRow}`,
        "weather_obs_file_url_https",
      ],
      [`UPDATE weather_obs_file SET sha256 = 'x' ${fileRow}`, "weather_obs_file_sha256_hex"],
      [`UPDATE weather_obs_file SET bytes = 0 ${fileRow}`, "weather_obs_file_bytes_positive"],
      [
        `UPDATE weather_obs_file SET member = 'other.txt' ${fileRow}`,
        "weather_obs_file_member_product",
      ],
      [`UPDATE weather_obs_file SET first_at = NULL ${fileRow}`, "weather_obs_file_span"],
      [`UPDATE weather_obs_file SET missing_in_file = 13201 ${fileRow}`, "weather_obs_file_counts"],
      [
        `UPDATE weather_obs_file SET produced_at = '2026-11-01 00:00+00' ${fileRow}`,
        "weather_obs_file_produced_after_fetch",
      ],
      [`UPDATE weather_obs_file SET site_id = 100000 ${fileRow}`, "weather_obs_file_site_range"],
      [`UPDATE weather_obs_file SET producer = 'x' ${fileRow}`, "weather_obs_file_producer_format"],
      [
        `INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes, fetched_at,
          member, first_at, last_at, rows_in_file, missing_in_file, periods_listed, produced_at,
          producer)
        SELECT source_id, product, site_id, url, sha256, bytes, fetched_at, member, first_at, last_at,
          rows_in_file, missing_in_file, periods_listed, produced_at, producer
          FROM weather_obs_file ${fileRow}`,
        "weather_obs_file_url_sha256_key",
      ],
    ];
    for (const [statement, constraint] of cases) {
      await expect(rows(statement)).rejects.toMatchObject({ constraint });
    }
    await expect(
      rows(`UPDATE weather_obs_hour SET temperature_file_id = 999999 ${hour}`),
    ).rejects.toThrow(/weather_obs_hour_temperature_file_id_fkey/);
    await expect(
      rows(`SELECT * FROM weather_at_stop_place(1, gen_random_uuid(), '2025-11-20 12:30+00')`),
    ).rejects.toThrow(/whole hour/);
    const read = await rows<{ parameter: string; status: string }>(
      `SELECT parameter, status FROM weather_at_stop_place(1, gen_random_uuid(), '2025-11-20 12:00+00')`,
    );
    expect(read).toEqual([
      { parameter: "temperature_c", status: "no_reference" },
      { parameter: "precipitation_mm", status: "no_reference" },
      { parameter: "gust_m_s", status: "no_reference" },
      { parameter: "snow_depth_cm", status: "no_reference" },
    ]);
    const stamps = await rows<{ stamp: Date }>(`SELECT dwd_hour_stamps('2025-10-26', 2) AS stamp`);
    expect(stamps.map((row) => row.stamp.toISOString())).toEqual([
      "2025-10-26T01:00:00.000Z",
      "2025-10-26T02:00:00.000Z",
    ]);
    await rows("DELETE FROM weather_obs_day");
    await rows("DELETE FROM weather_obs_hour");
    await rows("DELETE FROM weather_obs_period");
    await rows("DELETE FROM weather_obs_file");
    await rows("DELETE FROM source WHERE source_id = 'test-weather'");
  });

  it("refuses to run when an applied migration file changed", async () => {
    const tampered = await mkdtemp(join(tmpdir(), "gerlines-tampered-"));
    try {
      await cp(defaultMigrationsDir, tampered, { recursive: true });
      await writeFile(join(tampered, "0002_provenance.up.sql"), "SELECT 1;\n");
      await expect(getStatus({ ...runner, migrationsDir: tampered })).rejects.toThrow(
        /migration 2 provenance changed after it was applied/,
      );
      await expect(migrateUp({ ...runner, migrationsDir: tampered })).rejects.toThrow(
        /checksum mismatch/,
      );
    } finally {
      await rm(tampered, { recursive: true, force: true });
    }
  });

  it("rolls back a failing migration completely", async () => {
    const broken = await mkdtemp(join(tmpdir(), "gerlines-broken-"));
    try {
      await cp(defaultMigrationsDir, broken, { recursive: true });
      await writeFile(
        join(broken, probeFile("broken", "up")),
        "CREATE TABLE broken_probe (id int);\nSELECT 1 / 0;\n",
      );
      await writeFile(join(broken, probeFile("broken", "down")), "DROP TABLE broken_probe;\n");
      await expect(migrateUp({ ...runner, migrationsDir: broken })).rejects.toThrow(
        new RegExp(`migration ${probeVersion} broken \\(up\\) failed: division by zero`),
      );
      expect(await publicTables()).not.toContain("broken_probe");
      expect(await appliedVersions()).toEqual(versions);
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  });

  it("rolls back a migration whose history row cannot be written", async () => {
    const clashing = await mkdtemp(join(tmpdir(), "gerlines-clashing-"));
    try {
      await cp(defaultMigrationsDir, clashing, { recursive: true });
      await writeFile(
        join(clashing, probeFile("clash", "up")),
        `CREATE TABLE clash_probe (id int);
INSERT INTO gerlines_meta.migration (version, name, up_checksum, down_checksum, duration_ms)
VALUES (${probeVersion}, 'clash', repeat('0', 64), repeat('0', 64), 0);
`,
      );
      await writeFile(join(clashing, probeFile("clash", "down")), "DROP TABLE clash_probe;\n");
      await expect(migrateUp({ ...runner, migrationsDir: clashing })).rejects.toThrow(
        new RegExp(`migration ${probeVersion} clash \\(up\\) failed: duplicate key`),
      );
      expect(await publicTables()).not.toContain("clash_probe");
      expect(await appliedVersions()).toEqual(versions);
    } finally {
      await rm(clashing, { recursive: true, force: true });
    }
  });

  it("refuses to run while another run holds the lock", async () => {
    const holder = new pg.Client({ connectionString: databaseUrl });
    await holder.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1::bigint)", [migrationLockKey]);
      await expect(migrateUp({ ...runner, lockWaitMs: 300 })).rejects.toBeInstanceOf(
        MigrationLockError,
      );
    } finally {
      await holder.end();
    }
    expect(await migrateUp(runner)).toEqual([]);
  });

  it("runs a no-transaction migration statement by statement and records it", async () => {
    const concurrent = await mkdtemp(join(tmpdir(), "gerlines-concurrent-"));
    try {
      await cp(defaultMigrationsDir, concurrent, { recursive: true });
      await writeFile(
        join(concurrent, probeFile("concurrent_index", "up")),
        "-- gerlines:no-transaction\nCREATE INDEX CONCURRENTLY stop_place_name_probe_idx ON stop_place (name);\nANALYZE stop_place;\n",
      );
      await writeFile(
        join(concurrent, probeFile("concurrent_index", "down")),
        "-- gerlines:no-transaction\nDROP INDEX CONCURRENTLY stop_place_name_probe_idx;\n",
      );
      const options = { ...runner, migrationsDir: concurrent };
      expect((await migrateUp(options)).map((m) => m.version)).toEqual([probeVersion]);
      const [index] = await rows<{ valid: boolean }>(
        `SELECT i.indisvalid AS valid FROM pg_index i
          WHERE i.indexrelid = to_regclass('stop_place_name_probe_idx')`,
      );
      expect(index?.valid).toBe(true);
      expect((await getStatus(options)).at(-1)).toMatchObject({
        version: probeVersion,
        state: "applied",
      });
      expect((await migrateDown({ ...options, steps: 1 })).map((m) => m.version)).toEqual([
        probeVersion,
      ]);
      expect(await appliedVersions()).toEqual(versions);
    } finally {
      await rm(concurrent, { recursive: true, force: true });
    }
  });

  it("applies each migration once when two runs start together on a fresh database", async () => {
    const raceName = `${databaseName}_race`;
    const raceUrl = withDatabase(serverUrl, raceName);
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(raceName)} TEMPLATE template0`);
    try {
      const race = { databaseUrl: raceUrl, lockWaitMs: 60_000 };
      const [a, b] = await Promise.all([migrateUp(race), migrateUp(race)]);
      const applied = [...(a ?? []), ...(b ?? [])].map((m) => m.version).sort((x, y) => x - y);
      expect(applied).toEqual(versions);
      expect([a?.length, b?.length].sort((x = 0, y = 0) => x - y)).toEqual([0, versions.length]);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(raceName)} WITH (FORCE)`);
    }
  });

  it("guards archived days against a level-1 rebuild and against rolling back 0096", async () => {
    await rows(`SELECT assert_no_archived_days('recreating stat_stop')`);
    await rows(
      `INSERT INTO source (source_id, name, licence, attribution)
       VALUES ('test-archive', 'Test archive', 'CC0-1.0', 'Test')`,
    );
    await rows(
      `INSERT INTO history_archive_day (service_date, source_id, stop_events, legs)
       VALUES ('2025-11-12', 'test-archive', 1, 0)`,
    );
    try {
      await expect(rows(`SELECT assert_no_archived_days('recreating stat_stop')`)).rejects.toThrow(
        /recreating stat_stop.*1 archived service day.*reload/s,
      );
      expect((await migrateDown({ ...runner, steps: 15 })).map((m) => m.version)).toEqual([
        111, 110, 109, 108, 107, 106, 105, 104, 103, 102, 101, 100, 99, 98, 97,
      ]);
      await expect(migrateDown({ ...runner, steps: 1 })).rejects.toThrow(/reload them/);
      expect(await publicTables()).toContain("history_archive_day");
    } finally {
      await rows(`DELETE FROM history_archive_day`);
      await rows(`DELETE FROM source WHERE source_id = 'test-archive'`);
      await migrateUp(runner);
    }
  });

  it("rolls back one step at a time", async () => {
    const reviewerCheck = async () =>
      (
        await rows<{ definition: string }>(
          `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conname = 'vehicle_photo_reviewer_format'`,
        )
      )[0]?.definition ?? "";
    const personsGuards = () =>
      rows(
        `SELECT proname AS name FROM pg_proc
          WHERE proname IN ('notice_source_persons', 'notice_persons_guard', 'cause_map_only_stricter',
                            'cause_code_neutral_fixed')
          UNION ALL
         SELECT DISTINCT tgname FROM pg_trigger
          WHERE tgname IN ('notice_persons_guard', 'cause_map_only_stricter', 'cause_map_only_stricter_truncate',
                           'cause_code_neutral_fixed', 'cause_code_neutral_fixed_truncate')`,
      );
    expect(await personsGuards()).toHaveLength(9);
    const personsGuard = await migrateDown({ ...runner, steps: 1 });
    expect(personsGuard.map((m) => m.version)).toEqual(versions.slice(-1));
    expect(await personsGuards()).toEqual([]);
    const below0111 = versions.slice(0, -1);
    const trainNumbers = await migrateDown({ ...runner, steps: 1 });
    expect(trainNumbers.map((m) => m.version)).toEqual(below0111.slice(-1));
    expect(
      await rows(
        `SELECT 1 FROM information_schema.columns
          WHERE table_name = 'fleet_rule' AND column_name = 'train_numbers'`,
      ),
    ).toEqual([]);
    const below0110 = below0111.slice(0, -1);
    const cancelledIndex = await migrateDown({ ...runner, steps: 1 });
    expect(cancelledIndex.map((m) => m.version)).toEqual(below0110.slice(-1));
    expect(
      await rows(`SELECT 1 FROM pg_indexes WHERE indexname = 'stop_event_forecast_cancelled_idx'`),
    ).toEqual([]);
    const trackNotices = await migrateDown({ ...runner, steps: 1 });
    expect(trackNotices.map((m) => m.version)).toEqual(below0110.slice(-2, -1));
    expect((await publicTables()).filter((table) => table.startsWith("track_"))).toEqual([]);
    const links = await migrateDown({ ...runner, steps: 1 });
    expect(links.map((m) => m.version)).toEqual(below0110.slice(-3, -2));
    expect(
      (await publicTables()).filter((table) =>
        ["notice_link", "notice_link_reach"].includes(table),
      ),
    ).toEqual([]);
    expect(await publicTables()).toContain("train_notice");
    const policeNeutral = await migrateDown({ ...runner, steps: 1 });
    expect(policeNeutral.map((m) => m.version)).toEqual(below0110.slice(-4, -3));
    const [versionTwo] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM cause_map WHERE map_version = 2`,
    );
    expect(versionTwo?.count).toBe(0);
    expect(await publicTables()).not.toContain("cause_map_current");
    const [restoredViews] = await rows<{ board: string; statistic: string }>(
      `SELECT pg_get_viewdef('train_notice_board'::regclass) AS board,
              pg_get_viewdef('train_notice_statistic'::regclass) AS statistic`,
    );
    expect(restoredViews?.board).not.toContain("persons");
    expect(restoredViews?.statistic).toContain("cause_map m");
    const causeDeny = await migrateDown({ ...runner, steps: 1 });
    expect(causeDeny.map((m) => m.version)).toEqual(below0110.slice(-5, -4));
    const [medical] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM cause_map WHERE source_value = 'MEDIZINISCHER_NOTFALL'`,
    );
    expect(medical?.count).toBe(0);
    expect(await publicTables()).toContain("train_notice_statistic");
    const suspectRule = await migrateDown({ ...runner, steps: 1 });
    expect(suspectRule.map((m) => m.version)).toEqual(below0110.slice(-6, -5));
    const [readBody] = await rows<{ body: string }>(
      `SELECT prosrc AS body FROM pg_proc WHERE proname = 'weather_at_stop_place'`,
    );
    expect(readBody?.body).toContain("v_before");
    expect(readBody?.body).not.toContain("first_pass");
    const below0104 = below0110.slice(0, -6);
    const weather = await migrateDown({ ...runner, steps: 1 });
    expect(weather.map((m) => m.version)).toEqual(below0104.slice(-1));
    for (const table of [
      "weather_obs_day",
      "weather_obs_file",
      "weather_obs_hour",
      "weather_obs_period",
    ]) {
      expect(await publicTables()).not.toContain(table);
    }
    const [weatherLeft] = await rows<{ count: number }>(
      `SELECT ((SELECT count(*) FROM timescaledb_information.hypertables
                 WHERE hypertable_name = 'weather_obs_hour')
             + (SELECT count(*) FROM timescaledb_information.jobs
                 WHERE hypertable_name = 'weather_obs_hour')
             + (SELECT count(*) FROM pg_proc
                 WHERE proname IN ('weather_at_stop_place', 'dwd_hour_stamps')))::int AS count`,
    );
    expect(weatherLeft?.count).toBe(0);
    expect(await publicTables()).toContain("weather_site");
    const aliases = await migrateDown({ ...runner, steps: 1 });
    expect(aliases.map((m) => m.version)).toEqual(below0104.slice(-2, -1));
    expect(
      (await publicTables()).filter((table) => ["place_alias", "place_region"].includes(table)),
    ).toEqual([]);
    expect(await publicTables()).toContain("train_notice");
    const warnings = await migrateDown({ ...runner, steps: 1 });
    expect(warnings.map((m) => m.version)).toEqual(below0104.slice(-3, -2));
    const warningTables = [
      "warning_area",
      "warning_gap",
      "warning_text",
      "warning_text_shown",
      "warning_version",
    ];
    expect((await publicTables()).filter((table) => warningTables.includes(table))).toEqual([]);
    const [warningFunctions] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_proc
        WHERE proname IN ('stop_place_warnings', 'warning_versions_in_force', 'warning_area_not_police')`,
    );
    expect(warningFunctions?.count).toBe(0);
    expect(await publicTables()).toContain("signal_payload");
    const notices = await migrateDown({ ...runner, steps: 1 });
    expect(notices.map((m) => m.version)).toEqual(below0104.slice(-4, -3));
    const signalTables = [
      "cause_code",
      "cause_map",
      "facility_equipment",
      "facility_state",
      "signal_notice_key",
      "signal_payload",
      "train_notice",
      "train_notice_board",
      "train_notice_statistic",
    ];
    expect((await publicTables()).filter((table) => signalTables.includes(table))).toEqual([]);
    const [signalHypertables] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM timescaledb_information.hypertables
        WHERE hypertable_name IN ('facility_state', 'train_notice')`,
    );
    expect(signalHypertables?.count).toBe(0);
    const areas = await migrateDown({ ...runner, steps: 1 });
    expect(areas.map((m) => m.version)).toEqual(below0104.slice(-5, -4));
    for (const table of [
      "area",
      "area_place",
      "weather_site",
      "stop_place_weather_site",
      "stop_place_height",
    ]) {
      expect(await publicTables()).not.toContain(table);
    }
    expect(await publicTables()).toContain("station_tier");
    const tiers = await migrateDown({ ...runner, steps: 1 });
    expect(tiers.map((m) => m.version)).toEqual(below0104.slice(-6, -5));
    expect(await publicTables()).not.toContain("station_tier");
    expect(await reviewerCheck()).toContain("pick:");
    const pick = await migrateDown({ ...runner, steps: 1 });
    expect(pick.map((m) => m.version)).toEqual(below0104.slice(-7, -6));
    expect(await reviewerCheck()).not.toContain("pick:");
    const archive = await migrateDown({ ...runner, steps: 1 });
    expect(archive.map((m) => m.version)).toEqual(below0104.slice(-8, -7));
    expect(await publicTables()).not.toContain("history_archive_day");
    const columnstore = await migrateDown({ ...runner, steps: 1 });
    expect(columnstore.map((m) => m.version)).toEqual(below0104.slice(-9, -8));
    const [rollupPolicies] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM timescaledb_information.jobs WHERE proc_name = 'policy_compression'`,
    );
    expect(rollupPolicies?.count).toBe(4);
    const [rollupSettings] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM _timescaledb_catalog.continuous_agg ca
         JOIN _timescaledb_catalog.hypertable h ON h.id = ca.mat_hypertable_id
         JOIN _timescaledb_catalog.compression_settings s
           ON s.relid = format('%I.%I', h.schema_name, h.table_name)::regclass`,
    );
    expect(rollupSettings?.count).toBe(0);
    const level1 = await rows<{ interval: string }>(
      `SELECT d.time_interval::text AS interval FROM _timescaledb_catalog.continuous_agg ca
         JOIN _timescaledb_catalog.hypertable h ON h.id = ca.mat_hypertable_id
         JOIN timescaledb_information.dimensions d ON d.hypertable_name = h.table_name
        WHERE ca.user_view_name IN ('stat_stop', 'stat_segment')`,
    );
    expect(level1.map((row) => row.interval)).toEqual(["10 days", "10 days"]);
    const withoutColumnstore = below0104.slice(0, -9);
    const searchNames = await migrateDown({ ...runner, steps: 1 });
    expect(searchNames.map((m) => m.version)).toEqual(withoutColumnstore.slice(-1));
    expect(await publicTables()).not.toContain("stop_place_search_name");
    expect(await publicTables()).toContain("stop_place_display_name");
    const day = await migrateDown({ ...runner, steps: 1 });
    expect(day.map((m) => m.version)).toEqual(withoutColumnstore.slice(-2, -1));
    const [dayIndex] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_indexes WHERE indexname = 'formation_observation_day_idx'`,
    );
    expect(dayIndex?.count).toBe(0);
    const photo = await migrateDown({ ...runner, steps: 1 });
    expect(photo.map((m) => m.version)).toEqual(withoutColumnstore.slice(-3, -2));
    expect(await publicTables()).not.toContain("vehicle_photo");
    expect(await publicTables()).toContain("fleet_rule");
    const backfill = await migrateDown({ ...runner, steps: 1 });
    expect(backfill.map((m) => m.version)).toEqual(withoutColumnstore.slice(-4, -3));
    const [column] = await rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM information_schema.columns
        WHERE table_name = 'trip_instance' AND column_name = 'backfill'`,
    );
    expect(column?.count).toBe(0);
    const [quality] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'stop_event_final_quality_known' AND conrelid = 'stop_event'::regclass`,
    );
    expect(quality?.def).not.toContain("final_only");
    const fleet = await migrateDown({ ...runner, steps: 1 });
    expect(fleet.map((m) => m.version)).toEqual(withoutColumnstore.slice(-5, -4));
    expect(await publicTables()).not.toContain("fleet_rule");
    expect(await publicTables()).toContain("formation_observation");
    const formation = await migrateDown({ ...runner, steps: 1 });
    expect(formation.map((m) => m.version)).toEqual(withoutColumnstore.slice(-6, -5));
    expect(await publicTables()).not.toContain("formation_observation");
    const mainVersions = withoutColumnstore.slice(0, -6);
    const land = await migrateDown({ ...runner, steps: 1 });
    expect(land.map((m) => m.version)).toEqual(mainVersions.slice(-1));
    expect(await publicTables()).not.toContain("land_category_day");
    expect(await publicTables()).not.toContain("land_category_hour");
    expect(await publicTables()).toContain("land_day");
    const [left] = await rows<{ policies: number }>(
      `SELECT count(*)::int AS policies FROM timescaledb_information.jobs
        WHERE proc_name = 'policy_refresh_continuous_aggregate'`,
    );
    expect(left?.policies).toBe(7);
    const stub = await migrateDown({ ...runner, steps: 1 });
    expect(stub.map((m) => m.version)).toEqual(mainVersions.slice(-2, -1));
    expect(await publicTables()).not.toContain("shape_stub");
    expect(await publicTables()).toContain("shape_pattern");
    expect(await appliedVersions()).toEqual(mainVersions.slice(0, -2));
    const older = mainVersions.slice(0, -2);
    const threshold = await migrateDown({ ...runner, steps: 1 });
    expect(threshold.map((m) => m.version)).toEqual(older.slice(-1));
    const policies = await rows<{ name: string; end_offset: string }>(
      `SELECT hypertable_name AS name, (config->>'end_offset')::interval::text AS end_offset
         FROM timescaledb_information.jobs WHERE proc_name = 'policy_refresh_continuous_aggregate'
        ORDER BY 1`,
    );
    expect(policies).toEqual([
      { name: "stat_segment", end_offset: "-2 days" },
      { name: "stat_stop", end_offset: "-2 days" },
    ]);
    expect(await publicTables()).toContain("segment_day");
    expect(await appliedVersions()).toEqual(older.slice(0, -1));
    const reverted = await migrateDown({ ...runner, steps: 1 });
    expect(reverted.map((m) => m.version)).toEqual(older.slice(-2, -1));
    expect(await publicTables()).not.toContain("segment_day");
    expect(await publicTables()).toContain("stat_stop");
    expect(await appliedVersions()).toEqual(older.slice(0, -2));
    const rollups = await migrateDown({ ...runner, steps: 3 });
    expect(rollups.map((m) => m.version)).toEqual(older.slice(-5, -2).reverse());
    expect(await publicTables()).not.toContain("stat_stop");
    expect(await publicTables()).not.toContain("stop_place_land");
    expect(await appliedVersions()).toEqual(older.slice(0, -5));
    const registry = await migrateDown({ ...runner, steps: 1 });
    expect(registry.map((m) => m.version)).toEqual(older.slice(-6, -5));
    const triggers = await rows<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'shape_registry'::regclass AND NOT tgisinternal`,
    );
    expect(triggers).toEqual([]);
    const [fn] = await rows<{ fn: string | null }>(
      "SELECT to_regproc('shape_registry_append_only')::text AS fn",
    );
    expect(fn?.fn).toBeNull();
    expect(await appliedVersions()).toEqual(older.slice(0, -6));
    const next = await migrateDown({ ...runner, steps: 1 });
    expect(next.map((m) => m.version)).toEqual(older.slice(-7, -6));
    const [roles] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'livery_colour_role_known'`,
    );
    expect(roles?.def).toContain("'accent'");
    expect(roles?.def).not.toContain("'mask'");
    expect(await publicTables()).toContain("trip_product");
    expect(await publicTables()).toContain("shape_registry");
    expect(await appliedVersions()).toEqual(older.slice(0, -7));
    const third = await migrateDown({ ...runner, steps: 1 });
    expect(third.map((m) => m.version)).toEqual(older.slice(-8, -7));
    expect(await publicTables()).not.toContain("trip_product");
    expect(await publicTables()).toContain("shape_registry");
    expect(await publicTables()).toContain("trip_instance_source");
    expect(await appliedVersions()).toEqual(older.slice(0, -8));
  });

  it("migrates all the way down to an empty public schema", async () => {
    const reverted = await migrateDownAll(runner);
    expect(reverted.map((m) => m.version)).toEqual(versions.slice(0, -33).reverse());
    expect(await publicTables()).toEqual([]);
    expect(await extensions()).toEqual({ plpgsql: "1.0" });
    const [leftovers] = await rows<{ count: string }>(
      `SELECT (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public')
            + (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                WHERE n.nspname = 'public') AS count`,
    );
    expect(leftovers?.count).toBe("0");
    expect(await appliedVersions()).toEqual([]);
    expect(await migrateDownAll(runner)).toEqual([]);
  });

  it("migrates up again after a full rollback", async () => {
    expect((await migrateUp(runner)).map((m) => m.version)).toEqual(versions);
    expect(await publicTables()).toEqual(expectedTables);
    await expect(generateTypes({ databaseUrl, verify: true })).resolves.toContain(
      "export interface DB",
    );
  });
});
