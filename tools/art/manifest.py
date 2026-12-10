"""Scan icons/<family>/<id>_<size>.webp into client/src/ui/icons.json."""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from families import PUBLIC  # noqa: E402

PAT = re.compile(r'^(?P<id>.+)_(?P<size>\d+)\.webp$')


def build_manifest(public: Path) -> dict[str, dict[str, list[int]]]:
    out: dict[str, dict[str, list[int]]] = {}
    root = public / 'icons'
    if not root.is_dir():
        return out
    for fam in sorted(p for p in root.iterdir() if p.is_dir()):
        ids: dict[str, list[int]] = {}
        for f in fam.iterdir():
            m = PAT.match(f.name)
            if m:
                ids.setdefault(m['id'], []).append(int(m['size']))
        if ids:
            out[fam.name] = {k: sorted(v) for k, v in sorted(ids.items())}
    return out


def main():
    dest = PUBLIC.parents[1] / 'src' / 'ui' / 'icons.json'
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(build_manifest(PUBLIC), indent=2, sort_keys=True) + '\n')
    print(dest)


if __name__ == '__main__':
    main()
