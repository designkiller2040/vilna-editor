# 3D Studio

Start it with `start-logo3d.command`; it opens http://localhost:8765/studio.html

| File | What it is |
|---|---|
| `studio.html` | the page: menus, buttons, timeline |
| `studio.css` | how everything looks |
| `studio.js` | how everything works (section list at the top) |
| `server.py` | saves the project and the exports to `~/Logo3D Poster` |
| `index.html` | the first version of the app, kept as it was |
| `tests/` | a walk through every menu, to compare before and after a change |

Edit these files directly. Dated copies of every version are in `~/Logo3D Poster/versions`.

## Checking a change

Run the server on a spare port with a copy of the project (never the real one):

    PORT=8799 LOGO3D_SAVE_DIR=/path/to/a/copy python3 server.py

Open `/studio.html` there and run in the browser console: `(await import('/tests/check.js')).run('before')`.
The recording lands in the copy's `exports` folder. Make the change, record again as `after`, then run `tests/compare.py`.

## Lineup-only page (for handing to someone else)

`lineup.html` opens the same poster with the editor hidden: only the lineup words and an **Export video (MOV)** button.
The poster itself lives in `lineup/project.json` and the music in `lineup/audio.wav`. To refresh the poster, rebuild those two files from the studio
and bump `built` in `project.json` (visitors get the new poster on their next visit). It needs no server, so it works on GitHub Pages.
