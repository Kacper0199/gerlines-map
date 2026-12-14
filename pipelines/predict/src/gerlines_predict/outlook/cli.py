"""``gerlines-predict outlook <step>``: the data passes, fits, scores and served artefacts of the
outlook producers (pipelines/predict/README.md, Outlooks)."""

import argparse
import json
from datetime import date
from pathlib import Path

from gerlines_predict.outlook import protocol

STEPS = (
    "cells",
    "sizes",
    "transfers",
    "passages",
    "network",
    "lines",
    "punctuality",
    "transfer",
    "duration",
    "registry",
    "archive",
    "second",
)


def register(commands: argparse._SubParsersAction) -> None:
    outlook = commands.add_parser("outlook", help="outlooks from history (WP-16.8, 16.9 data)")
    outlook.add_argument("step", choices=STEPS)
    outlook.add_argument("--converted", type=Path, default=Path("data/backfill/piebro"))
    outlook.add_argument(
        "--archives", type=Path, default=Path("data/inputs/bahn-vorhersage/2026-10-29")
    )
    outlook.add_argument(
        "--archive-arrivals", type=Path, default=Path("data/weather/bahn-vorhersage-arrivals")
    )
    outlook.add_argument(
        "--plan-stations", type=Path, default=Path("data/weather/plan/stations.csv")
    )
    outlook.add_argument("--notices", type=Path, default=None, help="recorded notices as CSV")
    outlook.add_argument("--out", type=Path, default=Path("data/predict/outlook"))
    outlook.add_argument("--target", type=Path, default=None, help="the folder of served artefacts")
    outlook.add_argument("--first", type=date.fromisoformat, default=None)
    outlook.add_argument("--last", type=date.fromisoformat, default=None)
    outlook.add_argument("--untouched", action="store_true", help="score the untouched window too")
    outlook.add_argument("--design", action="store_true", help="read the design window only")
    outlook.add_argument(
        "--preview",
        action="store_true",
        help="punctuality: write the served files with every group, to check the format only",
    )
    outlook.add_argument(
        "--waive",
        action="append",
        default=[],
        help="a transfer gate left out of the verdict, named in the report (needs a decision)",
    )
    outlook.add_argument(
        "--registry", type=Path, default=Path("packages/schema/src/model-registry.json")
    )


def dispatch(args: argparse.Namespace) -> int | None:
    if args.command != "outlook":
        return None
    print(json.dumps(run(args), sort_keys=True, default=str))
    return 0


def run(args: argparse.Namespace) -> dict:  # noqa: PLR0911
    step = args.step
    if step == "cells":
        from gerlines_predict.outlook import cells  # noqa: PLC0415

        first = args.first or date(2025, 11, 1)
        return cells.build_cells(args.converted, args.out, first, args.last or protocol.PIEBRO_LAST)
    if step == "sizes":
        from gerlines_predict.outlook import sizes  # noqa: PLC0415

        return sizes.write_sizes(args.out)
    if step == "transfers":
        from gerlines_predict.outlook import cells, sizes  # noqa: PLC0415

        first = args.first or date(2025, 11, 1)
        last = args.last or protocol.PIEBRO_LAST
        return cells.build_transfers(
            args.converted, args.out, sizes.read_sizes(args.out), first, last
        )
    if step == "passages":
        from gerlines_predict.outlook import passages  # noqa: PLC0415

        first = args.first or protocol.DURATION_FIT[0]
        last = args.last or protocol.DURATION_UNTOUCHED[1]
        return passages.build(args.archives, args.plan_stations, args.out, first, last)
    if step == "network":
        from gerlines_predict.outlook import network  # noqa: PLC0415

        return network.run(args)
    if step == "lines":
        from gerlines_predict.outlook import lineday  # noqa: PLC0415

        return lineday.run(args)
    if step == "punctuality":
        from gerlines_predict.outlook import punctuality  # noqa: PLC0415

        return punctuality.run(args)
    if step == "transfer":
        from gerlines_predict.outlook import transfers  # noqa: PLC0415

        return transfers.run(args)
    if step == "archive":
        from gerlines_predict.outlook import archive, sizes  # noqa: PLC0415

        first = args.first or date(2024, 1, 1)
        last = args.last or protocol.ARCHIVE_TEST[1]
        return archive.build(args.archives, args.out, sizes.read_sizes(args.out), first, last)
    if step == "second":
        from gerlines_predict.outlook import second  # noqa: PLC0415

        return second.run(args)
    if step == "registry":
        from gerlines_predict.outlook import registry  # noqa: PLC0415

        return registry.run(args)
    from gerlines_predict.outlook import durations  # noqa: PLC0415

    return durations.run(args)
