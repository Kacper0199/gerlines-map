"""Figures from the curve table: differences to the reference bin with intervals, PNG at 200 dpi.

Needs the optional extra ``figures`` (matplotlib).
"""

import json
import textwrap
from dataclasses import dataclass
from pathlib import Path

import matplotlib as mpl

mpl.use("Agg")

import matplotlib.pyplot as plt
import numpy as np
import polars as pl

from gerlines_weather.cells import GROUP_LABELS, GROUPS
from gerlines_weather.model import MIN_DAYS, MIN_OBSERVED, MIN_VALID
from gerlines_weather.sources import BASE_VARIABLES, BY_NAME, GUST, GUST_24H

SURFACE = "#fcfcfb"
INK = "#0b0b0b"
SECONDARY = "#52514e"
MUTED = "#8a8985"
GRID = "#e4e3df"
BAND = "#e7f0fb"
SERIES = ("#2a78d6", "#eb6834", "#1baf7a")
LANDS_SHOWN = ("BY", "NW", "NI")
LAND_NAMES = {
    "DE": "Germany",
    "BY": "Bayern",
    "NW": "Nordrhein-Westfalen",
    "NI": "Niedersachsen",
}
DPI = 200
FOOTER_WIDTH = 230
LAYOUT = {
    "left": 0.06,
    "right": 0.985,
    "top": 0.915,
    "bottom": 0.125,
    "hspace": 0.62,
    "wspace": 0.2,
}
LEFT_OUT_Y = 0.96

mpl.rcParams.update(
    {
        "figure.facecolor": SURFACE,
        "axes.facecolor": SURFACE,
        "axes.edgecolor": MUTED,
        "axes.labelcolor": SECONDARY,
        "axes.titlecolor": INK,
        "axes.titlesize": 10,
        "axes.labelsize": 9,
        "xtick.color": SECONDARY,
        "ytick.color": SECONDARY,
        "xtick.labelsize": 7.5,
        "ytick.labelsize": 8,
        "font.size": 9,
        "legend.fontsize": 8.5,
        "legend.frameon": False,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.grid": True,
        "axes.grid.axis": "y",
        "grid.color": GRID,
        "grid.linewidth": 0.6,
    }
)


def _footer(run: dict, extra: str = "") -> str:
    window = (
        f"Window {run['first_day']} to {run['last_day']}, {run['days']} service days, "
        f"{run['rows_planned']:,} planned and {run['rows_observed']:,} observed arrivals of rail "
        f"runs at {run['stations']} DB stations, the {run['per_land']} busiest per Land or all "
        "where a Land has fewer. "
    )
    method = (
        "Each point is the difference to the reference bin at the same time of day, weekday type "
        "and half month (and Land for Germany), from a linear probability model. Thick whiskers: "
        f"Newey-West 95 % intervals across days, lag 3. Thin whiskers: {run['replicates']} draws "
        "of 7-day blocks. "
    )
    rule = (
        f"Bins with under {MIN_OBSERVED:,} observed arrivals, under {MIN_DAYS} service days or "
        f"under {MIN_VALID:.0%} valid draws are left out (an x at the top of the panel). Filled "
        "marks are the primary set (Germany, harsh bins, late by 6 minutes); everything "
        "else is exploratory. An association in past data, not a forecast and not a cause."
    )
    sources = (
        "Delays: DB Timetables (IRIS) finals via piebro/deutsche-bahn-data, CC BY 4.0. Weather: "
        "Source: Deutscher Wetterdienst, CDC hourly and daily station observations, CC BY 4.0. "
        "Station positions: DB StaDa, CC BY 4.0. Contains information from OpenHolidays API, "
        "available under the ODbL."
    )
    paragraphs = (window + method, rule + extra, sources)
    return "\n".join(textwrap.fill(text, FOOTER_WIDTH) for text in paragraphs)


@dataclass(frozen=True, slots=True)
class Style:
    offset: float
    color: str
    label: str


def _select(frame: pl.DataFrame, scope: str, group: str, variable: str) -> pl.DataFrame:
    return frame.filter(
        (pl.col("scope") == scope) & (pl.col("group") == group) & (pl.col("variable") == variable)
    ).sort("bin")


def _numbers(part: pl.DataFrame, column: str) -> np.ndarray:
    if column not in part.columns:
        return np.full(part.height, np.nan)
    return part[column].cast(pl.Float64).fill_null(np.nan).to_numpy() * 100


def _series(ax, part: pl.DataFrame, metric: str, style: Style) -> None:
    """Differences in points with a Newey-West whisker (where the table has one) and a thin
    7-day block whisker; filled marks for primary rows, an x at the top for bins left out."""
    x = part["bin"].to_numpy() + style.offset
    y = _numbers(part, metric)
    nw_low, nw_high = _numbers(part, f"{metric}_nw_low"), _numbers(part, f"{metric}_nw_high")
    block_low = _numbers(part, f"{metric}_block_low")
    block_high = _numbers(part, f"{metric}_block_high")
    shown = np.isfinite(y)
    has_nw = shown & np.isfinite(nw_low)
    ax.vlines(x[has_nw], nw_low[has_nw], nw_high[has_nw], color=style.color, linewidth=1.6)
    has_block = shown & np.isfinite(block_low)
    ax.vlines(
        x[has_block] + 0.05,
        block_low[has_block],
        block_high[has_block],
        color=style.color,
        linewidth=0.7,
        alpha=0.7,
    )
    ax.plot(x, y, color=style.color, linewidth=1.4, label=style.label)
    primary = part["primary"].to_numpy() if "primary" in part.columns else np.zeros(len(x), bool)
    ax.plot(x[shown & primary], y[shown & primary], "o", color=style.color, markersize=4.5)
    ax.plot(
        x[shown & ~primary],
        y[shown & ~primary],
        "o",
        markerfacecolor=SURFACE,
        markeredgecolor=style.color,
        markersize=4.5,
    )
    ax.plot(
        x[~shown],
        np.full((~shown).sum(), LEFT_OUT_Y),
        "x",
        color=style.color,
        markersize=4,
        transform=ax.get_xaxis_transform(),
        clip_on=False,
    )


def _axes(ax, variable_name: str, ylabel: str | None) -> None:
    variable = BY_NAME[variable_name]
    ax.axhline(0, color=MUTED, linewidth=0.8)
    ax.set_xticks(range(len(variable.bin_labels)))
    ax.set_xticklabels(variable.bin_labels, rotation=35, ha="right")
    ax.set_xlabel(f"{variable.label} ({variable.unit})")
    ax.set_xlim(-0.6, len(variable.bin_labels) - 0.4)
    if ylabel:
        ax.set_ylabel(ylabel)


def _allowed_bands(ax, part: pl.DataFrame) -> None:
    for bin_index in part.filter(pl.col("allowed"))["bin"].to_list():
        ax.axvspan(bin_index - 0.4, bin_index + 0.4, color=BAND, zorder=0)


def _finish(fig, axes, texts: tuple[str, str], path: Path, columns: int) -> Path:
    title, footer = texts
    handles, labels = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper center", ncol=columns, bbox_to_anchor=(0.5, 0.965))
    fig.suptitle(title, x=0.01, ha="left", fontsize=13, color=INK, y=0.99)
    fig.text(0.01, 0.005, footer, fontsize=7, color=SECONDARY, va="bottom")
    fig.subplots_adjust(**LAYOUT)
    fig.savefig(path, dpi=DPI)
    plt.close(fig)
    return path


def germany_late6(frame: pl.DataFrame, run: dict, path: Path) -> Path:
    fig, axes = plt.subplots(len(BASE_VARIABLES), len(GROUPS), figsize=(13, 14.5), squeeze=False)
    for row, variable in enumerate(BASE_VARIABLES):
        for column, group in enumerate(GROUPS):
            ax = axes[row, column]
            part = _select(frame, "DE", group, variable.name)
            _allowed_bands(ax, part)
            _series(ax, part, "diff_late6_adjusted", Style(-0.1, SERIES[0], "Weather of the hour"))
            real_columns = [c for c in part.columns if c.startswith("diff_late6_adjusted")]
            placebo = (
                part.with_columns(pl.lit(value=False).alias("primary"))
                .drop(real_columns)
                .rename(
                    {
                        c: c.removeprefix("placebo_")
                        for c in part.columns
                        if c.startswith("placebo_diff_late6_adjusted")
                    }
                )
            )
            _series(
                ax,
                placebo,
                "diff_late6_adjusted",
                Style(0.1, SERIES[1], "Placebo: weather of 28 days earlier"),
            )
            _axes(ax, variable.name, "Points against the reference bin" if column == 0 else None)
            if row == 0:
                ax.set_title(GROUP_LABELS[group])
    extra = " Shaded bins clear every gate of the rule for statements on screen."
    return _finish(
        fig,
        axes,
        (
            "Germany: difference in the share of arrivals 6 or more minutes late, by weather",
            _footer(run, extra),
        ),
        path,
        2,
    )


def laender_late6(frame: pl.DataFrame, run: dict, path: Path) -> Path:
    fig, axes = plt.subplots(len(BASE_VARIABLES), len(GROUPS), figsize=(13, 14.5), squeeze=False)
    scopes = ("DE", *LANDS_SHOWN)
    colors = (INK, *SERIES)
    offsets = np.linspace(-0.18, 0.18, len(scopes))
    for row, variable in enumerate(BASE_VARIABLES):
        for column, group in enumerate(GROUPS):
            ax = axes[row, column]
            for scope, color, offset in zip(scopes, colors, offsets, strict=True):
                part = _select(frame, scope, group, variable.name).with_columns(
                    pl.lit(value=False).alias("primary")
                )
                _series(ax, part, "diff_late6_adjusted", Style(offset, color, LAND_NAMES[scope]))
            _axes(ax, variable.name, "Points against the reference bin" if column == 0 else None)
            if row == 0:
                ax.set_title(GROUP_LABELS[group])
    return _finish(
        fig,
        axes,
        (
            "Exploratory: Germany and three Länder, difference in the share 6 or more minutes late",
            _footer(run, " All series in this figure are exploratory."),
        ),
        path,
        len(scopes),
    )


def germany_cancelled(frame: pl.DataFrame, run: dict, path: Path) -> Path:
    fig, axes = plt.subplots(len(BASE_VARIABLES), len(GROUPS), figsize=(13, 14.5), squeeze=False)
    series = (
        ("diff_cancelled_adjusted", Style(-0.1, SERIES[2], "Cancelled")),
        (
            "diff_late6_or_cancelled_adjusted",
            Style(0.1, INK, "6 or more minutes late or cancelled"),
        ),
    )
    for row, variable in enumerate(BASE_VARIABLES):
        for column, group in enumerate(GROUPS):
            ax = axes[row, column]
            part = _select(frame, "DE", group, variable.name).with_columns(
                pl.lit(value=False).alias("primary")
            )
            for metric, style in series:
                _series(ax, part, metric, style)
            _axes(ax, variable.name, "Points against the reference bin" if column == 0 else None)
            if row == 0:
                ax.set_title(GROUP_LABELS[group])
    return _finish(
        fig,
        axes,
        (
            "Exploratory: Germany, cancellations and the combined outcome, by weather",
            _footer(run, " All series in this figure are exploratory."),
        ),
        path,
        2,
    )


def gust_exposures(frame: pl.DataFrame, run: dict, path: Path) -> Path:
    outcomes = (
        ("diff_late6_adjusted", "6 or more minutes late"),
        ("diff_late6_or_cancelled_adjusted", "6 or more minutes late or cancelled"),
    )
    fig, axes = plt.subplots(len(outcomes), len(GROUPS), figsize=(13, 8.5), squeeze=False)
    exposures = (
        (GUST.name, Style(-0.1, SERIES[0], "Highest gust in the hour")),
        (GUST_24H.name, Style(0.1, SERIES[2], "Highest gust of the previous 24 hours")),
    )
    for row, (metric, label) in enumerate(outcomes):
        for column, group in enumerate(GROUPS):
            ax = axes[row, column]
            for name, style in exposures:
                part = _select(frame, "DE", group, name).with_columns(
                    pl.lit(value=False).alias("primary")
                )
                _series(ax, part, metric, style)
            _axes(ax, GUST.name, f"{label} (points)" if column == 0 else None)
            if row == 0:
                ax.set_title(GROUP_LABELS[group])
    layout = {**LAYOUT, "bottom": 0.2, "top": 0.88, "hspace": 0.55}
    handles, labels = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper center", ncol=2, bbox_to_anchor=(0.5, 0.95))
    fig.suptitle(
        "Exploratory: Germany, gusts in the same hour and over the previous 24 hours",
        x=0.01,
        ha="left",
        fontsize=13,
        color=INK,
        y=0.99,
    )
    fig.text(0.01, 0.005, _footer(run, " Gust sites: 133."), fontsize=7, color=SECONDARY)
    fig.subplots_adjust(**layout)
    fig.savefig(path, dpi=DPI)
    plt.close(fig)
    return path


def confounding(frame: pl.DataFrame, run: dict, path: Path) -> Path:
    fig, axes = plt.subplots(1, len(GROUPS), figsize=(13, 6.2), squeeze=False)
    for column, group in enumerate(GROUPS):
        ax = axes[0, column]
        part = _select(frame, "DE", group, "temperature")
        raw = part.with_columns(pl.lit(value=False).alias("primary"))
        _series(ax, raw, "diff_late6_unadjusted", Style(-0.08, MUTED, "Unadjusted"))
        _series(
            ax,
            part,
            "diff_late6_adjusted",
            Style(0.08, SERIES[0], "Adjusted for hour, weekday type, half month, Land"),
        )
        _axes(ax, "temperature", "Points against 10 to 15 °C" if column == 0 else None)
        ax.set_title(GROUP_LABELS[group])
    handles, labels = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper center", ncol=2, bbox_to_anchor=(0.5, 0.93))
    fig.suptitle(
        "Germany: share 6 or more minutes late by temperature, before and after the adjustment",
        x=0.01,
        ha="left",
        fontsize=12,
        color=INK,
    )
    fig.text(0.01, 0.005, _footer(run), fontsize=6.5, color=SECONDARY, va="bottom")
    fig.subplots_adjust(left=0.06, right=0.985, top=0.8, bottom=0.33, wspace=0.2)
    fig.savefig(path, dpi=DPI)
    plt.close(fig)
    return path


def draw_all(out: Path, curves_folder: str = "curves") -> dict:
    curves = out / curves_folder
    frame = pl.read_csv(curves / "curves.csv", infer_schema_length=None)
    run = json.loads((curves / "run.json").read_text())
    plan = json.loads((out / "plan" / "plan.json").read_text())
    run = {**run, "stations": plan["stations"], "per_land": plan["per_land"]}
    target = out / "figures"
    target.mkdir(parents=True, exist_ok=True)
    paths = [
        germany_late6(frame, run, target / "germany-late6.png"),
        laender_late6(frame, run, target / "laender-late6-exploratory.png"),
        germany_cancelled(frame, run, target / "germany-cancelled-exploratory.png"),
        gust_exposures(frame, run, target / "gust-exposures-exploratory.png"),
        confounding(frame, run, target / "temperature-unadjusted-and-adjusted.png"),
    ]
    return {"figures": [str(path) for path in paths]}
