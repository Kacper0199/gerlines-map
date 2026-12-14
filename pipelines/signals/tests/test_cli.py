import pytest

from gerlines_signals import cli
from gerlines_signals.build import BuildError
from gerlines_signals.cells import CellError
from gerlines_signals.sites import SiteListError


@pytest.mark.parametrize(
    ("error", "code", "text"),
    [
        (CellError("cell 42 is not a 9-digit number"), 2, "warn cell file is not usable"),
        (SiteListError("expected seven columns"), 2, "site list is not usable"),
        (BuildError("feed version 9 does not exist"), 1, "feed version 9"),
    ],
)
def test_main_turns_input_errors_into_a_message_and_an_exit_code(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    error: Exception,
    code: int,
    text: str,
) -> None:
    def fail(_args: object) -> int:
        raise error

    monkeypatch.setattr(cli, "cmd_fetch_reference", fail)
    assert cli.main(["--data", ".", "fetch-reference"]) == code
    assert text in capsys.readouterr().err
