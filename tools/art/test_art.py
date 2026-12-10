import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from finish import finish  # noqa: E402
from frame import key_frame  # noqa: E402
from manifest import build_manifest  # noqa: E402


def test_finish_writes_each_size(tmp_path):
    src = tmp_path / 's.png'
    Image.new('RGB', (1200, 1100), (200, 40, 40)).save(src)
    paths = finish(src, tmp_path / 'o', 'x', (64, 128))
    assert len(paths) == 2
    for p, s in zip(paths, (64, 128)):
        im = Image.open(p)
        assert im.size == (s, s) and im.format == 'WEBP'


def test_key_frame_makes_green_transparent(tmp_path):
    im = Image.new('RGB', (64, 64), (0, 255, 0))
    im.paste((0x8a, 0x6a, 0x3a), (8, 8, 56, 56))
    src = tmp_path / 'f.png'
    im.save(src)
    out = key_frame(src, tmp_path / 'f.webp', 64)
    o = Image.open(out).convert('RGBA')
    assert o.getpixel((0, 0))[3] == 0
    assert o.getpixel((32, 32))[3] == 255


def test_manifest_lists_ids_and_sizes(tmp_path):
    for rel in ('skills/a_64.webp', 'skills/a_128.webp', 'styles/v_256.webp',
                'skills/junk.webp', 'skills/b_x.webp', 'skills/readme.txt'):
        p = tmp_path / 'icons' / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b'')
    assert build_manifest(tmp_path) == {'skills': {'a': [64, 128]}, 'styles': {'v': [256]}}


def _webp(path, size, colour=(90, 60, 160)):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new('RGB', (size, size), colour).save(path, 'WEBP')


def test_contact_sheet_has_a_cell_per_item(tmp_path):
    from sheet import contact_sheet
    art = tmp_path / 'art'
    _webp(art / 'skills' / 'final' / 'wind_cut_128.webp', 128)
    _webp(art / 'skills' / 'final' / 'wind_cut_64.webp', 64)
    batch = {'batch': 't', 'family': 'skills', 'anchor': 'ART/x.png', 'items': [
        {'id': 'wind_cut', 'group': 'vanguard', 'accent': 'teal', 'shape': 's', 'subject': 'x'},
        {'id': 'fire_bolt', 'group': 'pyromancer', 'accent': 'orange', 'shape': 't', 'subject': 'y'},
    ]}
    out = contact_sheet(batch, tmp_path / 'sheet.png', art=art, public=tmp_path / 'pub')
    assert out == tmp_path / 'sheet.png'
    im = Image.open(out)
    assert im.width > 0 and im.height > 0


def test_install_copies_and_updates_manifest(tmp_path):
    import json
    from install import install
    art = tmp_path / 'art'
    public = tmp_path / 'client' / 'public' / 'ui'
    for s in (64, 128):
        _webp(art / 'skills' / 'final' / f'wind_cut_{s}.webp', s)
        _webp(art / 'skills' / 'final' / f'other_{s}.webp', s)
    _webp(public / 'icons' / 'skills' / f'axe_strike_64.webp', 64)
    batch = {'batch': 't', 'family': 'skills', 'anchor': 'ART/x.png', 'items': [
        {'id': 'wind_cut', 'group': 'g', 'accent': 'teal', 'shape': 's', 'subject': 'x'},
        {'id': 'axe_strike', 'group': 'g', 'accent': 'orange', 'shape': 'axe', 'done': True},
    ]}
    paths = install(batch, art=art, public=public)
    assert sorted(p.name for p in paths) == ['wind_cut_128.webp', 'wind_cut_64.webp']
    assert not (public / 'icons' / 'skills' / 'other_64.webp').exists()
    manifest = json.loads((tmp_path / 'client' / 'src' / 'ui' / 'icons.json').read_text())
    assert manifest == {'skills': {'axe_strike': [64], 'wind_cut': [64, 128]}}


def _frame_png(path, size=96, band=10, colour=(138, 106, 58)):
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    im.paste(colour + (255,), (0, 0, size, size))
    im.paste((0, 0, 0, 0), (band, band, size - band, size - band))
    im.save(path, 'WEBP', lossless=True)


FRAME_BATCH = {'batch': 'f', 'family': 'frames', 'kind': 'frame', 'anchor': 'ART/spike/panel_frame.png', 'items': [
    {'id': 'button', 'group': 'frames', 'size': 96, 'slice': 15, 'border': 7, 'subject': 'x'},
    {'id': 'tooltip', 'group': 'frames', 'size': 64, 'slice': 10, 'border': 10, 'subject': 'y'},
]}


def test_install_frames_go_to_frames_dir(tmp_path):
    import json
    from install import install
    art = tmp_path / 'art'
    public = tmp_path / 'client' / 'public' / 'ui'
    _frame_png(art / 'frames' / 'final' / 'button.webp')
    _frame_png(art / 'frames' / 'final' / 'tooltip.webp', 64)
    _frame_png(art / 'frames' / 'final' / 'other.webp')
    _frame_png(public / 'frames' / 'panel.webp')
    _webp(public / 'icons' / 'skills' / 'a_64.webp', 64)
    manifest = tmp_path / 'client' / 'src' / 'ui' / 'icons.json'
    manifest.parent.mkdir(parents=True)
    manifest.write_text('{"keep": 1}\n')
    paths = install(FRAME_BATCH, art=art, public=public)
    assert sorted(p.relative_to(public).as_posix() for p in paths) == ['frames/button.webp', 'frames/tooltip.webp']
    assert (public / 'frames' / 'panel.webp').exists()
    assert not (public / 'frames' / 'other.webp').exists()
    assert not (public / 'icons' / 'frames').exists()
    assert json.loads(manifest.read_text()) == {'keep': 1}  # frames are not icons: the manifest is untouched


def test_install_frames_refuses_missing_finals(tmp_path):
    import pytest
    from install import install
    with pytest.raises(FileNotFoundError):
        install(FRAME_BATCH, art=tmp_path / 'art', public=tmp_path / 'pub')


def test_nine_slice_keeps_corners_and_stretches_edges(tmp_path):
    from sheet import nine_slice
    src = Image.new('RGBA', (96, 96), (0, 0, 0, 0))
    src.paste((255, 0, 0, 255), (0, 0, 15, 15))      # top-left corner block
    src.paste((0, 0, 255, 255), (15, 0, 81, 15))     # top edge
    out = nine_slice(src, 15, 15, (300, 120))
    assert out.size == (300, 120)
    assert out.getpixel((0, 0)) == (255, 0, 0, 255) and out.getpixel((14, 14)) == (255, 0, 0, 255)
    assert out.getpixel((150, 5)) == (0, 0, 255, 255)
    assert out.getpixel((150, 60))[3] == 0              # no fill: the centre stays empty
    half = nine_slice(src, 15, 7, (120, 40))
    assert half.getpixel((6, 6)) == (255, 0, 0, 255) and half.getpixel((60, 3)) == (0, 0, 255, 255)


def test_frame_sheet_shows_each_frame(tmp_path):
    from sheet import contact_sheet
    art = tmp_path / 'art'
    _frame_png(art / 'frames' / 'final' / 'button.webp')
    out = contact_sheet(FRAME_BATCH, tmp_path / 'f.png', art=art, public=tmp_path / 'pub')
    im = Image.open(out)
    assert im.width >= 2 * 300 and im.height > 2 * 120


def test_weight_counts_bytes(tmp_path):
    from weight import ui_weight
    for rel, n in (('icons/skills/a_64.webp', 100), ('icons/skills/a_128.webp', 250), ('frames/panel.webp', 7)):
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b'x' * n)
    assert ui_weight(tmp_path) == 357


def test_families_include_crafting():
    from families import FAMILIES
    assert 'materials' in FAMILIES and 'weapons' in FAMILIES


def test_sheet_names_crafting_ids(tmp_path, monkeypatch):
    import sheet
    from PIL import ImageDraw
    drawn = []
    orig = ImageDraw.ImageDraw.text

    def spy(self, xy, text, *a, **k):
        drawn.append(text)
        return orig(self, xy, text, *a, **k)

    monkeypatch.setattr(ImageDraw.ImageDraw, 'text', spy)
    batch = {'batch': 't5', 'family': 'skills', 'anchor': 'ART/x.png', 'items': [
        {'id': 'flame_slash', 'group': 'vanguard', 'accent': 'a', 'shape': 's', 'subject': 'x'},
        {'id': 'flame_axe', 'group': 'weapons', 'accent': 'b', 'shape': 't', 'subject': 'y'},
    ]}
    out = sheet.contact_sheet(batch, tmp_path / 's.png', art=tmp_path / 'art', public=tmp_path / 'pub')
    assert out == tmp_path / 's.png' and out.exists()
    assert 'MISSING NAME' not in drawn
    assert '炎刃斬' in drawn and '炎の戦斧' in drawn


def test_sheet_marks_an_unnamed_id(tmp_path, monkeypatch):
    import sheet
    from PIL import ImageDraw
    drawn = []
    orig = ImageDraw.ImageDraw.text
    monkeypatch.setattr(ImageDraw.ImageDraw, 'text',
                        lambda self, xy, text, *a, **k: (drawn.append(text), orig(self, xy, text, *a, **k))[1])
    batch = {'batch': 't6', 'family': 'materials', 'anchor': 'ART/x.png', 'items': [
        {'id': 'no_such_thing', 'group': 'materials', 'accent': 'a', 'shape': 's', 'subject': 'x'},
    ]}
    sheet.contact_sheet(batch, tmp_path / 's.png', art=tmp_path / 'art', public=tmp_path / 'pub')
    assert 'MISSING NAME' in drawn
