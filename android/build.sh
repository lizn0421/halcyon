#!/usr/bin/env bash
# Halcyon Android — manual build pipeline (aapt2 → javac → d8 → apksigner)
set -euo pipefail

SDK="$HOME/Android/Sdk"
BT="$SDK/build-tools/35.0.0"
PLATFORM="$SDK/platforms/android-35/android.jar"
JBR="$HOME/android-studio/jbr"
JAVA="$JBR/bin/java"
JAVAC="$JBR/bin/javac"
KEYTOOL="$JBR/bin/keytool"
export PATH="$JBR/bin:$PATH"

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/app/src/main"
BUILD="$ROOT/build"
OUT="$ROOT/Halcyon.apk"

rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex"

echo "==> aapt2 compile"
"$BT/aapt2" compile --dir "$APP/res" -o "$BUILD/res.zip"

echo "==> aapt2 link"
"$BT/aapt2" link \
  -o "$BUILD/unsigned.apk" \
  -I "$PLATFORM" \
  --manifest "$APP/AndroidManifest.xml" \
  -A "$APP/assets" \
  --java "$BUILD/gen" \
  --auto-add-overlay \
  "$BUILD/res.zip"

echo "==> javac"
find "$BUILD/gen" -name '*.java' > "$BUILD/sources.txt"
find "$APP/java" -name '*.java' >> "$BUILD/sources.txt"
"$JAVAC" -nowarn \
  --release 8 \
  -classpath "$PLATFORM" \
  -d "$BUILD/classes" \
  @"$BUILD/sources.txt" 2>/dev/null

echo "==> d8"
find "$BUILD/classes" -name '*.class' > "$BUILD/classlist.txt"
"$BT/d8" --release --lib "$PLATFORM" --min-api 26 \
  --output "$BUILD/dex" \
  $(cat "$BUILD/classlist.txt") 2>/dev/null

echo "==> package"
cd "$BUILD"
cp "$BUILD/unsigned.apk" "$BUILD/packed.apk"
zip -qj "$BUILD/packed.apk" "$BUILD/dex/classes.dex"

echo "==> zipalign"
"$BT/zipalign" -f 4 "$BUILD/packed.apk" "$BUILD/aligned.apk"

echo "==> keystore"
if [ ! -f "$ROOT/halcyon.keystore" ]; then
  "$KEYTOOL" -genkeypair -keystore "$ROOT/halcyon.keystore" -alias halcyon \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass halcyon2026 -keypass halcyon2026 \
    -dname "CN=Halcyon, OU=Personal, O=lizn0816, C=CN" >/dev/null 2>&1
fi

echo "==> sign"
"$BT/apksigner" sign \
  --ks "$ROOT/halcyon.keystore" \
  --ks-pass pass:halcyon2026 --key-pass pass:halcyon2026 \
  --out "$OUT" \
  "$BUILD/aligned.apk"

"$BT/apksigner" verify --print-certs "$OUT" | head -3
echo "==> done: $OUT ($(du -h "$OUT" | cut -f1))"
