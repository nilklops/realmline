import os
from pathlib import Path

# ART: the working folder of sources and finished icons (outside git); default <repo>/.art
ART = Path(os.environ.get('ART') or Path(__file__).resolve().parents[2] / '.art')
PUBLIC = Path(__file__).resolve().parents[2] / 'client' / 'public' / 'ui'
FAMILIES = ('skills', 'styles', 'statuses', 'buildings', 'summons',
            'summon_skills', 'items', 'cosmetics', 'actions', 'materials', 'weapons')
SIZES = {'styles': (64, 128, 256)}
DEFAULT_SIZES = (64, 128)


def sizes_for(family: str) -> tuple[int, ...]:
    return SIZES.get(family, DEFAULT_SIZES)
