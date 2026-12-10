"""Write data/master.json keeping the hand formatting of the sections that did not change.

json.dumps(indent=2) of the whole file would reflow hand-formatted sections (family_counters' one-line rows);
write_master re-dumps only the top-level sections whose value changed and keeps the others' text verbatim.
"""
import json

_dec = json.JSONDecoder()


def _ws(t, i):
    while t[i] in " \t\r\n":
        i += 1
    return i


def sections(text):
    """the top-level keys of a JSON object text and the (start, end) of each value's text"""
    out = {}
    i = _ws(text, 0)
    assert text[i] == "{"
    i = _ws(text, i + 1)
    while text[i] != "}":
        key, i = _dec.raw_decode(text, i)
        i = _ws(text, i)
        assert text[i] == ":"
        i = _ws(text, i + 1)
        _, end = _dec.raw_decode(text, i)
        out[key] = (i, end)
        i = _ws(text, end)
        if text[i] == ",":
            i = _ws(text, i + 1)
    return out


def write_master(path, m):
    with open(path, encoding="utf-8") as f:
        old_text = f.read()
    old = json.loads(old_text)
    spans = sections(old_text)
    parts = []
    for k, v in m.items():
        if k in old and old[k] == v and k in spans:
            a, b = spans[k]
            body = old_text[a:b]
        else:
            body = json.dumps(v, indent=2, ensure_ascii=False).replace("\n", "\n  ")
        parts.append("  " + json.dumps(k, ensure_ascii=False) + ": " + body)
    text = "{\n" + ",\n".join(parts) + "\n}"
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
