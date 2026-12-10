# public/audio

The game's sound files. They are **not** covered by the repository's MIT or CC BY licences: see
[LICENSE.md](LICENSE.md).

## Layout

| Path | Used for | Played by |
| --- | --- | --- |
| `sfx/<id>_<n>.ogg` | one-shot sound effects, `n` = 1..variants (a random variant per play) | `src/audio.ts` (`SFX_NAMES`, `SFX_VARIANTS`, `sfxUrl`) |
| `music/<id>.mp3` | music tracks (`calm1`, `calm2`, `combat1`, `combat2`, `final`) and stingers (`st_start`, `st_final`, `st_victory`, `st_defeat`) | `src/music.ts`, `src/musicdir.ts` (`TRACKS`, `STINGERS`) |
| `amb/<id>.ogg` | ambience beds (`field`, `battle_far`, `battle_near`) | `src/music.ts` (`AMBIENCE`) |
| `voice/<voice>/<line>.ogg` | team-radio voice lines, one folder per voice (`m1`, `f1`), one file per line id of `data/radio.json` | `src/radio/voice.ts` (`voiceUrl`) |

## Manifest

There is no manifest file to edit: `vite.config.ts` lists the audio files present in this directory when the
build (or the dev server) starts and bakes the list into the client (`__AUDIO_FILES__`). The client only requests
listed files, so a missing file costs no request and no 404.

## Removing or replacing the files

- **Remove** any file (or the whole directory except this README): sound effects without a file fall back to the
  synthesised recipes in `src/audio.ts`; music, ambience and voice lines without a file simply stay silent. The
  game runs the same otherwise. Note that `src/audiomgr.test.ts` checks the files listed above are present; drop
  or adapt that test in a fork without them.
- **Replace** a sound with your own: put a file with the same path and name here (keep the extension, or change the
  URL helper named in the table). For a sound effect with a different number of variants, change its count in
  `SFX_VARIANTS`.
- Restart the dev server (or rebuild) after adding or removing files so the list is baked again.
