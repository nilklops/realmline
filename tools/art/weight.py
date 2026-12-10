"""Total bytes of client/public/ui (Global Constraints: <= 8 MB). Exit 1 when over."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from families import PUBLIC  # noqa: E402

LIMIT = 8 * 1024 * 1024


def ui_weight(public: Path) -> int:
    """bytes of every file under `public` (the client/public/ui directory)"""
    return sum(p.stat().st_size for p in public.rglob('*') if p.is_file())


def main() -> int:
    n = ui_weight(PUBLIC)
    print(f'{PUBLIC}: {n} bytes = {n / (1024 * 1024):.2f} MB (limit {LIMIT / (1024 * 1024):.0f} MB)')
    return 1 if n > LIMIT else 0


if __name__ == '__main__':
    sys.exit(main())
