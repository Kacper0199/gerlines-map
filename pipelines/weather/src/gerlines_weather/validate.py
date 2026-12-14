"""A strict reader of the JSON Schema keywords the served artefacts use, and no others.

Supported: ``type`` (one name or a list), ``properties``, ``required``, ``additionalProperties``
(false or a schema), ``items``, ``minItems``, ``maxItems``, ``enum``, ``const``, ``minimum``,
``maximum``, ``exclusiveMinimum``, ``minLength``, ``maxLength``, ``pattern``, ``$ref`` to
``#/$defs/<name>`` (alone, or with an annotation only), and the annotations ``$schema``, ``$id``,
``$defs``, ``title`` and ``description``. A schema with any other keyword, or with a keyword
beside a ``$ref``, is refused, so it never promises a check that is not made. Booleans are not
numbers here, as in JSON Schema.
"""

import re
from collections.abc import Callable

ANNOTATIONS = frozenset({"$schema", "$id", "$defs", "title", "description"})


class SchemaError(ValueError):
    """A value that does not fit its schema; ``path`` names where, dot separated."""

    def __init__(self, path: str, message: str) -> None:
        super().__init__(f"{path or '(root)'}: {message}")
        self.path = path


def _is_type(value: object, name: str) -> bool:
    checks: dict[str, Callable[[object], bool]] = {
        "object": lambda v: isinstance(v, dict),
        "array": lambda v: isinstance(v, list),
        "string": lambda v: isinstance(v, str),
        "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
        "number": lambda v: isinstance(v, int | float) and not isinstance(v, bool),
        "boolean": lambda v: isinstance(v, bool),
        "null": lambda v: v is None,
    }
    if name not in checks:
        msg = f"unknown type {name}"
        raise ValueError(msg)
    return checks[name](value)


def _join(path: str, key: object) -> str:
    return f"{path}.{key}" if path else str(key)


class _Validator:
    def __init__(self, root: dict) -> None:
        self.definitions = root.get("$defs", {})

    def resolve(self, schema: dict) -> dict:
        reference = schema.get("$ref")
        if reference is None:
            return schema
        beside = set(schema) - {"$ref", "title", "description"}
        if beside:
            msg = f"keywords {sorted(beside)} beside $ref would not be checked"
            raise ValueError(msg)
        prefix = "#/$defs/"
        if not reference.startswith(prefix) or reference[len(prefix) :] not in self.definitions:
            msg = f"unknown reference {reference}"
            raise ValueError(msg)
        return self.definitions[reference[len(prefix) :]]

    def check(self, value: object, schema: dict, path: str) -> None:
        schema = self.resolve(schema)
        unknown = set(schema) - KEYWORDS - ANNOTATIONS
        if unknown:
            msg = f"unsupported keywords {sorted(unknown)}"
            raise ValueError(msg)
        for keywords, rule in RULES:
            if not keywords.isdisjoint(schema):
                rule(self, value, schema, path)


def _type(validator: _Validator, value: object, schema: dict, path: str) -> None:
    del validator
    names = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
    if not any(_is_type(value, name) for name in names):
        raise SchemaError(path, f"expected {' or '.join(names)}")


def _enum(validator: _Validator, value: object, schema: dict, path: str) -> None:
    del validator
    if not any(value == option and type(value) is type(option) for option in schema["enum"]):
        raise SchemaError(path, f"not one of {schema['enum']}")


def _const(validator: _Validator, value: object, schema: dict, path: str) -> None:
    del validator
    if value != schema["const"] or type(value) is not type(schema["const"]):
        raise SchemaError(path, f"expected {schema['const']!r}")


def _numeric(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _bounds(validator: _Validator, value: object, schema: dict, path: str) -> None:
    del validator
    if not _numeric(value):
        return
    if "minimum" in schema and value < schema["minimum"]:
        raise SchemaError(path, f"below {schema['minimum']}")
    if "maximum" in schema and value > schema["maximum"]:
        raise SchemaError(path, f"above {schema['maximum']}")
    if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
        raise SchemaError(path, f"not above {schema['exclusiveMinimum']}")


def _string(validator: _Validator, value: object, schema: dict, path: str) -> None:
    del validator
    if not isinstance(value, str):
        return
    if len(value) < schema.get("minLength", 0):
        raise SchemaError(path, f"shorter than {schema['minLength']}")
    if "maxLength" in schema and len(value) > schema["maxLength"]:
        raise SchemaError(path, f"longer than {schema['maxLength']}")
    if "pattern" in schema and re.search(schema["pattern"], value) is None:
        raise SchemaError(path, f"does not match {schema['pattern']}")


def _array(validator: _Validator, value: object, schema: dict, path: str) -> None:
    if not isinstance(value, list):
        return
    if len(value) < schema.get("minItems", 0):
        raise SchemaError(path, f"fewer than {schema['minItems']} items")
    if "maxItems" in schema and len(value) > schema["maxItems"]:
        raise SchemaError(path, f"more than {schema['maxItems']} items")
    if "items" in schema:
        for index, item in enumerate(value):
            validator.check(item, schema["items"], _join(path, index))


def _object(validator: _Validator, value: object, schema: dict, path: str) -> None:
    if not isinstance(value, dict):
        return
    properties = schema.get("properties", {})
    for key in schema.get("required", []):
        if key not in value:
            raise SchemaError(_join(path, key), "required")
    extra = schema.get("additionalProperties", True)
    for key, item in value.items():
        if key in properties:
            validator.check(item, properties[key], _join(path, key))
        elif extra is False:
            raise SchemaError(_join(path, key), "not allowed")
        elif isinstance(extra, dict):
            validator.check(item, extra, _join(path, key))


RULES: tuple[tuple[frozenset[str], Callable[[_Validator, object, dict, str], None]], ...] = (
    (frozenset({"type"}), _type),
    (frozenset({"enum"}), _enum),
    (frozenset({"const"}), _const),
    (frozenset({"minimum", "maximum", "exclusiveMinimum"}), _bounds),
    (frozenset({"minLength", "maxLength", "pattern"}), _string),
    (frozenset({"minItems", "maxItems", "items"}), _array),
    (frozenset({"properties", "required", "additionalProperties"}), _object),
)
KEYWORDS = frozenset().union(*(keywords for keywords, _ in RULES), {"$ref"})


def validate(value: object, schema: dict) -> None:
    """Raises ``SchemaError`` at the first place ``value`` does not fit ``schema``."""
    _Validator(schema).check(value, schema, "")
