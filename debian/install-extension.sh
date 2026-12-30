#!/bin/sh
# Stage the Praya extension into a Debian package tree for one variant.
#
# Usage:
#   debian/install-extension.sh <dest-dir> <PRAYA_GENERIC 0|1>
#
# Generates distro.js / distro.py / metadata.json for the variant into a
# scratch directory (so the working tree is left untouched), resolves the
# uuid, and installs the extension under
# <dest-dir>/usr/share/gnome-shell/extensions/<uuid>/.
set -e

DEST="$1"
GENERIC="$2"

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_DIR"

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT

PRAYA_GENERIC="$GENERIC" PRAYA_DISTRO_OUT="$SCRATCH" tools/gen-distro.sh >/dev/null
# Ask the generator for the uuid directly instead of importing distro.js with
# Node: the packaging build must not depend on a JavaScript runtime.
UUID="$(PRAYA_GENERIC="$GENERIC" tools/gen-distro.sh --print-uuid)"

EXT="$DEST/usr/share/gnome-shell/extensions/$UUID"
install -d "$EXT"

# Variant-agnostic sources.
for f in extension.js indicator.js constants.js chatbot.js chatbotEndpoint.js taskbar.js \
	translations.js touch-helper.js startButton.js searchProviders.js \
	searchResults.js searchEngine.js powerIndicator.js panelHeight.js notch.js notchMonitor.js overviewLayout.js overviewPanel.js workspaceGlance.js workspaceGlanceLayout.js monitorRows.js monitorWorkspaces.js monitorWorkspaceViews.js rivals.js leftoverUnit.js sessionRepair.js contributors.py stylesheet.css; do
	install -m 644 "$f" "$EXT/"
done
install -m 755 praya-preferences.py lowspec-dialog.py "$EXT/"

# Generated per-variant files.
install -m 644 "$SCRATCH/distro.js" "$SCRATCH/distro.py" "$SCRATCH/metadata.json" "$EXT/"

# App indicators (from the AppIndicator extension, see debian/copyright).
install -d "$EXT/appindicator/tools" "$EXT/appindicator/interfaces-xml"
for f in appindicator/*.js; do
	case "$f" in *.test.js) continue ;; esac
	install -m 644 "$f" "$EXT/appindicator/"
done
install -m 644 appindicator/tools/busAnalyzer.js "$EXT/appindicator/tools/"
install -m 644 appindicator/interfaces-xml/*.xml "$EXT/appindicator/interfaces-xml/"

# Assets and translations.
install -d "$EXT/assets"
install -m 644 assets/logo-white.png "$EXT/assets/"
install -d "$EXT/locale"
for lang in $(cat po/LINGUAS); do
	install -d "$EXT/locale/$lang/LC_MESSAGES"
	install -m 644 "locale/$lang/LC_MESSAGES/praya.mo" "$EXT/locale/$lang/LC_MESSAGES/"
done

# Consistency guard (see issue #15): every ES module imported by the
# extension's own sources must be present in the staging tree. Without
# this check, adding a new module to the code but forgetting to register
# it above ships a .deb that installs a broken extension -- fail loudly
# at build time instead.
missing="$(for js in "$EXT"/*.js; do
	grep -hoE "from '\./[^']+'" "$js" || true
done | sed -e "s|^from '\./||" -e "s|'\$||" | sort -u | while read -r mod; do
	[ -f "$EXT/$mod" ] || echo "$mod"
done)"
if [ -n "$missing" ]; then
	echo "ERROR: imported module(s) missing from the staged package: $missing" >&2
	echo "Register them in debian/install-extension.sh (cf. issue #15)." >&2
	exit 1
fi

echo "Staged $UUID into $DEST"
