#!/usr/bin/env bash
# The Beastwars trailer, end to end:
#   1. timeline.json from the voice-over word timings (words.json)
#   2. every frame rendered by the game engine (client/trailer.html), and the
#      EXTRAS segment captured from the real game page (tools/trailer/extras.js)
#   3. the audio mix (voice, the game's music, the fight's sounds)
#   4. the MP4
#
#   tools/trailer/build.sh [dir=X:/KODE/beastwars-trailer]
#
# Needs: a Beastwars server on $URL (default http://127.0.0.1:3140), Playwright
# in $PLAYWRIGHT_DIR, ffmpeg in $FFMPEG, python with numpy, and the voice-over
# in <dir>/vo/*.wav with <dir>/words.json (OmniVoice + faster-whisper; see the
# trailer notes in the commit that added this script).
set -euo pipefail
DIR=${1:-X:/KODE/beastwars-trailer}
URL=${URL:-http://127.0.0.1:3140}
FFMPEG=${FFMPEG:-C:/Users/dagth/AppData/Local/com.debpalash.omnivoice-studio/tools/ffmpeg.exe}
export FFMPEG
cd "$(dirname "$0")/../.."
node tools/trailer/timeline.js "$DIR"
node tools/trailer/render.js --dir "$DIR" --url "$URL" --w 1920 --h 1080 --fps 30 --frames frames
# the EXTRAS frames come from the real game page (HUD editor, Mouse tab)
node tools/trailer/extras.js --dir "$DIR" --url "$URL" --frames frames
python tools/trailer/mix.py "$DIR" events.json
"$FFMPEG" -y -v error -framerate 30 -i "$DIR/frames/%05d.jpg" -i "$DIR/mix.wav" \
  -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest -movflags +faststart \
  "$DIR/beastwars_trailer.mp4"
echo "wrote $DIR/beastwars_trailer.mp4"
