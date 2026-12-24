#!/usr/bin/env bash
# Run from the repository root on Ubuntu 24.04 with gcc-mingw-w64-x86-64-win32 and nasm.
set -euo pipefail
out="$PWD/windows-media"
tools="$out/PodcastMedia"
mkdir -p "$tools"
archive=ffmpeg-8.1.4.tar.xz
sha=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
cp "$0" "$tools/"
curl -fsSL --retry 3 "https://ffmpeg.org/releases/$archive" -o "$out/$archive"
echo "$sha  $out/$archive" | sha256sum -c -
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xf "$out/$archive" -C "$work" --strip-components=1
cd "$work"
./configure --target-os=mingw32 --arch=x86_64 --enable-cross-compile \
  --cross-prefix=x86_64-w64-mingw32- --extra-ldflags=-static \
  --disable-gpl --disable-nonfree --disable-shared --enable-static \
  --disable-avdevice --disable-swscale --disable-everything --disable-autodetect \
  --disable-network --disable-doc --disable-debug --enable-protocol=file,pipe \
  --enable-demuxer=matroska,mov,wav,mp3,aac,flac,ogg,aiff,pcm_f32le \
  --enable-decoder=aac,aac_latm,alac,ac3,eac3,mp3,mp3float,mp2,opus,vorbis,flac,pcm_\* \
  --enable-parser=aac,aac_latm,ac3,mpegaudio,opus,vorbis,flac \
  --enable-filter=aresample,atrim,asetpts,apad,asettb,aformat,abuffer,abuffersink,anull \
  --enable-encoder=pcm_f32le,pcm_s16le --enable-muxer=wav,pcm_s16le,pcm_f32le
make -j"$(nproc)" ffmpeg.exe ffprobe.exe
cp ffmpeg.exe ffprobe.exe COPYING.LGPLv2.1 LICENSE.md "$tools/"
