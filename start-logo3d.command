#!/bin/bash
# Double-click to start the Logo -> 3D app. Leave this window open while you work.
cd "$(dirname "$0")"
(sleep 1.5; open "http://localhost:8765/studio.html") &
python3 server.py
