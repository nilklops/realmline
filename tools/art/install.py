"""Install an approved batch: ART/<family>/final/<id>_*.webp -> client/public/ui/icons/<family>/,
then regenerate client/src/ui/icons.json. A frame batch ("kind": "frame") copies
ART/frames/final/<id>.webp -> client/public/ui/frames/ instead (frames are not in the manifest).
Run only after the user approved the contact sheet.

CLI: python3 tools/art/install.py <batch.json>
"""
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from families import ART, PUBLIC  # noqa: E402
from manifest import build_manifest  # noqa: E402


def install(batch: dict, *, art: Path = ART, public: Path = PUBLIC) -> list[Path]:
    family = batch['family']
    frames = batch.get('kind') == 'frame'
    src_dir = art / family / 'final'
    dest = public / 'frames' if frames else public / 'icons' / family
    ids = [it['id'] for it in batch['items'] if not it.get('done')]
    if frames:
        found = {i: [f] if (f := src_dir / f'{i}.webp').exists() else [] for i in ids}
    else:
        found = {i: sorted(src_dir.glob(f'{i}_*.webp')) for i in ids}
    missing = [i for i, fs in found.items() if not fs]
    if missing:
        raise FileNotFoundError(f'no finals in {src_dir} for: {", ".join(missing)}')
    dest.mkdir(parents=True, exist_ok=True)
    copied = []
    for fs in found.values():
        for f in fs:
            copied.append(Path(shutil.copy2(f, dest / f.name)))
    if frames:
        return copied
    manifest = public.parents[1] / 'src' / 'ui' / 'icons.json'
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps(build_manifest(public), indent=2, sort_keys=True) + '\n')
    return copied


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 1:
        sys.exit('usage: install.py <batch.json>')
    for p in install(json.loads(Path(argv[0]).read_text(encoding='utf-8'))):
        print(p)


if __name__ == '__main__':
    main()
