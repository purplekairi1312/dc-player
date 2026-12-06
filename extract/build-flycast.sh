#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 purplekairi1312
# Build Flycast 2.7 with dc-player's patch, for extract.py.
#   sh extract/build-flycast.sh [folder]      (default: ./flycast-dc-player)
# Needs git, cmake, ninja, a C++ compiler and Flycast's build dependencies
# (SDL2, libcurl, zlib, libzip and the GL headers). The result: <folder>/build/flycast
set -e
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-flycast-dc-player}
if [ ! -d "$dir" ]; then
	git clone --depth 1 --branch v2.7 --recursive https://github.com/flyinghead/flycast.git "$dir"
fi
cd "$dir"
git apply --check "$here/flycast-dc-player.patch" 2>/dev/null && git apply "$here/flycast-dc-player.patch"
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DUSE_BREAKPAD=OFF
cmake --build build --target flycast
echo "built: $(pwd)/build/flycast"
