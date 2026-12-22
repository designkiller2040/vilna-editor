#!/usr/bin/env python3
"""Rebuild lineup/project.json (+ lineup/audio.wav) from the live studio project in ~/Logo3D Poster.
Run it from the app folder after changing the poster in the studio:  python3 tools/build_lineup.py"""
import json, os, time, wave
H = os.path.expanduser('~/Logo3D Poster'); DUR = 30
LOST = {'Lineup top': 'RYSA\nTOLYA TEC {B2B} ADHD+\nK3RZC', 'Lineup bottom': 'MAAT {(LIVE)}\n421 KRU\nPRINGLZ {B2B} NEUTRINO', '1.01': '{1.01}', '2.01': '{2.01}'}
live = json.load(open(H + '/studio.json')); d = live['keys']
L = json.loads(d['logo3d.studio.layers'])
for l in L:
    if l.get('name') in LOST and not isinstance(l.get('txt'), str): l['txt'] = LOST[l['name']]
d['logo3d.studio.layers'] = json.dumps(L, separators=(',', ':'))
tr = json.loads(d['logo3d.studio.audTrim'])
if not os.path.exists('lineup/audio.wav') or tr['s'] != 0:        # cut the music the poster uses (first DUR seconds of the chosen part)
    w = wave.open(H + '/media/bgaudio'); sr = w.getframerate(); w.setpos(int(tr['s'] * sr)); fr = w.readframes(int(DUR * sr))
    o = wave.open('lineup/audio.wav', 'wb'); o.setparams(w.getparams()); o.writeframes(fr); o.close()
    tr['s'] = 0; tr['e'] = DUR
d['logo3d.studio.audTrim'] = json.dumps(tr)
json.dump({'v': 1, 'built': int(time.time()), 'keys': d}, open('lineup/project.json', 'w'), separators=(',', ':'))
print('lineup/project.json rebuilt from the studio project "%s" (saved %s)' % (d.get('logo3d.studio.name'), live.get('saved')))
