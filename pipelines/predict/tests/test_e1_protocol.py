import json
from datetime import date, timedelta

from gerlines_predict.e1 import protocol
from gerlines_predict.e1.protocol import V2
from gerlines_predict.e1.sample import Sample


def manifest_only(tmp_path, first: date, last: date, left_out=()) -> Sample:
    folder = tmp_path / "sample"
    folder.mkdir()
    days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
    document = {
        "days": [{"service_date": d.isoformat()} for d in days],
        "crawl_gaps": {
            "model_days_left_out": {d.isoformat(): ["test"] for d in left_out},
            "model_whole_weeks": [],
            "model_rule": {"rule": "synthetic"},
        },
        "source": {"id": "synthetic", "licence": "none", "credit": "none"},
    }
    (folder / "manifest.json").write_text(json.dumps(document))
    return Sample.read(folder)


def test_the_fit_of_a_week_is_the_eight_weeks_up_to_its_saturday_without_named_days(tmp_path):
    sample = manifest_only(tmp_path, V2.first_day, V2.last_day)
    fold = V2.week(sample, date(2025, 6, 16))
    assert fold.test_days == tuple(date(2025, 6, 16) + timedelta(days=d) for d in range(7))
    assert fold.fit_days[0] == date(2025, 4, 20)
    assert fold.fit_days[-1] == date(2025, 6, 14)
    named = {date(2025, 4, 21), date(2025, 5, 1), date(2025, 5, 29), date(2025, 6, 9)}
    assert named.isdisjoint(fold.fit_days)
    assert len(fold.fit_days) == 56 - 4


def test_a_week_with_a_day_left_out_is_dropped_and_not_replaced(tmp_path):
    sample = manifest_only(tmp_path, V2.first_day, V2.last_day, left_out=(date(2025, 7, 9),))
    mondays = [fold.test_days[0] for fold in V2.window(sample)]
    assert date(2025, 7, 7) not in mondays
    assert len(mondays) == 5
    later = V2.week(sample, date(2025, 7, 21))
    assert date(2025, 7, 9) not in later.fit_days


def test_the_protocol_keeps_the_untouched_month_out_of_the_gate_window(tmp_path):
    sample = manifest_only(tmp_path, V2.first_day, V2.last_day)
    assert V2.check(sample) == []
    window = V2.window(sample)
    assert len(window) == 6
    assert max(d for fold in window for d in (*fold.fit_days, *fold.test_days)) < date(2025, 8, 1)
    month = V2.month(sample)
    assert [fold.test_days[0] for fold in month] == list(V2.month_mondays)
    assert all(d.month == 8 for fold in month for d in fold.test_days)


def test_a_week_reads_the_file_of_the_day_before_it(tmp_path):
    sample = manifest_only(tmp_path, V2.first_day, V2.last_day)
    fold = V2.week(sample, date(2025, 6, 16))
    files = protocol.files_with_previous(sample, fold.test_days)
    assert files[0].name == "2025-06-15.parquet"
    assert len(files) == 8
    first = protocol.files_with_previous(sample, (V2.first_day,))
    assert [path.name for path in first] == ["2025-04-19.parquet"]
