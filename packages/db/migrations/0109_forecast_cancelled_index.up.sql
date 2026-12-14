-- gerlines:no-transaction
-- The few cancelled predictions of each trip, so a station board reads the cancelled stops of its trains through an
-- index instead of every prediction row of each trip (measured on one day: a large station's two hours read about
-- 17,000 pages for 214 calls, 2,200 with this index, which takes about 0.4 MB a day). Built one chunk per transaction,
-- so the ingest's inserts wait for one chunk's build at a time, not for the whole table.
CREATE INDEX IF NOT EXISTS stop_event_forecast_cancelled_idx ON stop_event_forecast (trip_instance_id, observed_at)
  WITH (timescaledb.transaction_per_chunk) WHERE cancelled;
