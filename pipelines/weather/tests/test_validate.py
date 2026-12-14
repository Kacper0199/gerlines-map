import pytest

from gerlines_weather.validate import SchemaError, validate

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["id", "count", "share", "tags", "kind"],
    "properties": {
        "id": {"type": "string", "pattern": "^[a-z]+$", "minLength": 2},
        "count": {"type": "integer", "minimum": 0},
        "share": {"type": ["number", "null"], "minimum": 0, "maximum": 1},
        "tags": {"type": "array", "items": {"enum": ["a", "b"]}, "minItems": 1},
        "kind": {"const": "x"},
    },
}
GOOD = {"id": "ab", "count": 3, "share": 0.5, "tags": ["a"], "kind": "x"}


def test_a_value_that_fits_passes():
    validate(GOOD, SCHEMA)
    validate({**GOOD, "share": None}, SCHEMA)


@pytest.mark.parametrize(
    ("change", "path"),
    [
        ({"id": "AB"}, "id"),
        ({"id": "a"}, "id"),
        ({"count": -1}, "count"),
        ({"count": 1.5}, "count"),
        ({"count": True}, "count"),
        ({"share": 2}, "share"),
        ({"share": "0.5"}, "share"),
        ({"tags": []}, "tags"),
        ({"tags": ["c"]}, "tags.0"),
        ({"kind": "y"}, "kind"),
        ({"extra": 1}, "extra"),
    ],
)
def test_a_value_that_does_not_fit_names_its_path(change, path):
    with pytest.raises(SchemaError) as raised:
        validate({**GOOD, **change}, SCHEMA)
    assert raised.value.path == path


def test_a_missing_required_key_is_named():
    with pytest.raises(SchemaError, match="kind"):
        validate({key: value for key, value in GOOD.items() if key != "kind"}, SCHEMA)


def test_references_to_definitions_are_followed():
    schema = {
        "$defs": {"pair": {"type": "array", "items": {"type": "integer"}, "maxItems": 2}},
        "type": "object",
        "properties": {"pair": {"$ref": "#/$defs/pair"}},
        "required": ["pair"],
    }

    validate({"pair": [1, 2]}, schema)
    with pytest.raises(SchemaError, match="pair"):
        validate({"pair": [1, 2, 3]}, schema)


def test_a_keyword_beside_a_reference_is_refused_rather_than_dropped():
    schema = {
        "$defs": {"count": {"type": "integer"}},
        "type": "object",
        "properties": {"count": {"$ref": "#/$defs/count", "minimum": 1}},
    }

    with pytest.raises(ValueError, match="beside"):
        validate({"count": 0}, schema)


def test_an_unknown_keyword_is_refused_so_the_schema_cannot_promise_more_than_is_checked():
    with pytest.raises(ValueError, match="uniqueItems"):
        validate([1], {"type": "array", "uniqueItems": True})
