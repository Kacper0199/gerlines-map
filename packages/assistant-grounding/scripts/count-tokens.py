"""Count tokens of the texts that `scripts/token-texts.ts` wrote, with public tokenizers.

Usage: python count-tokens.py <texts.json> <out.json> <qwen3 tokenizer.json>

Tokenizers: o200k_base and cl100k_base (tiktoken, OpenAI models) and the Qwen3 tokenizer (an open
weights model of 2025). No tokenizer of Claude is public; none was measured. Needs the Python
packages tiktoken and tokenizers with their encodings at hand; no network is used here.
"""

import json
import sys
from collections.abc import Callable
from pathlib import Path

import tiktoken
from tokenizers import Tokenizer


def mean(values: list[int]) -> float:
    return round(sum(values) / len(values), 2)


def references(shapes: list[dict], count: Callable[[str], int]) -> dict:
    return {
        "references": len(shapes),
        "inline_mean": mean([count(s["inline"]) for s in shapes]),
        "segment_mean": mean([count(s["segment"]) for s in shapes]),
        "footnote_mean": mean([count(s["footnote"]) + count(s["footnoteLine"]) for s in shapes]),
        "written_number_mean": mean([count(s["rendered"]) for s in shapes]),
        "handle_reference_mean": mean([count(f"{{{{v{i + 1}}}}}") for i in range(len(shapes))]),
    }


def results(items: list[dict], count: Callable[[str], int]) -> dict:
    plain = sum(count(r["plain"]) for r in items)
    handled = sum(count(r["handled"]) for r in items)
    values = sum(r["values"] for r in items)
    return {
        "results": len(items),
        "values": values,
        "tokens_plain": plain,
        "tokens_with_handles": handled,
        "extra_tokens_per_value": round((handled - plain) / values, 2),
        "extra_share": round((handled - plain) / plain, 3),
    }


def main() -> None:
    texts_path, out_path, qwen_path = sys.argv[1:4]
    texts = json.loads(Path(texts_path).read_text(encoding="utf-8"))
    qwen = Tokenizer.from_file(qwen_path)
    o200k = tiktoken.get_encoding("o200k_base")
    cl100k = tiktoken.get_encoding("cl100k_base")
    counters: dict[str, Callable[[str], int]] = {
        "o200k_base": lambda text: len(o200k.encode(text)),
        "cl100k_base": lambda text: len(cl100k.encode(text)),
        "qwen3": lambda text: len(qwen.encode(text, add_special_tokens=False).ids),
    }
    out: dict[str, dict] = {"instructions": {}, "references": {}, "results": {}}
    for name, count in counters.items():
        out["instructions"][name] = {
            item["id"]: {"characters": len(item["text"]), "tokens": count(item["text"])}
            for item in texts["instructions"]
        }
        out["references"][name] = references(texts["shapes"], count)
        out["results"][name] = results(texts["results"], count)
    Path(out_path).write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
