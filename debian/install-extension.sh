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
for f in extension.js indicator.js constants.js chatbot.js chatbotEndpoint.js chatHistory.js chatImages.js chatLocalTools.js openNotches.js chatMarkdown.js chatSession.js chatTools.js chatView.js chatVoice.js chatWindow.js chatWindowLayout.js taskbar.js taskbarSlide.js \
	translations.js touch-helper.js startButton.js searchProviders.js \
	searchResults.js searchEngine.js powerIndicator.js panelHeight.js notch.js notchMonitor.js bannerNotch.js bannerNotchLayout.js splitPanel.js overviewLayout.js overviewPanel.js workspaceGlance.js workspaceGlanceLayout.js dragReorder.js favouriteOrder.js monitorRows.js monitorWorkspaces.js monitorWorkspaceViews.js rivals.js leftoverUnit.js sessionRepair.js agentList.js agentService.js agentPill.js agentPillLayout.js agentExpansion.js agentMenu.js agentExpansionLayout.js notchShape.js barMenu.js menuNotch.js menuLayout.js marquee.js contributors.py stylesheet.css; do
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
install -m 644 assets/logo-white.png assets/agent-*-symbolic.svg assets/chat-*-symbolic.svg "$EXT/assets/"

# What makes Claude Code and Claude Chat show up in the panel (agents/README.md).
install -d "$EXT/agents/.claude-plugin" "$EXT/agents/claude-code/.claude-plugin" \
	"$EXT/agents/claude-code/hooks" "$EXT/agents/claude-chat" "$EXT/agents/praya-chat"
install -m 644 agents/README.md "$EXT/agents/"
install -m 644 agents/.claude-plugin/marketplace.json "$EXT/agents/.claude-plugin/"
install -m 644 agents/claude-code/.claude-plugin/plugin.json "$EXT/agents/claude-code/.claude-plugin/"
install -m 644 agents/claude-code/hooks/hooks.json "$EXT/agents/claude-code/hooks/"
install -m 755 agents/claude-code/praya-agent-hook.py "$EXT/agents/claude-code/"
install -m 755 agents/claude-chat/praya-agent-mcp.py "$EXT/agents/claude-chat/"
# The tools of the AI chat, for the provider "Claude Code"
install -m 755 agents/praya-chat/praya-chat-tools.py "$EXT/agents/praya-chat/"
install -d "$EXT/locale"
for lang in $(cat po/LINGUAS); do
	install -d "$EXT/locale/$lang/LC_MESSAGES"
	install -m 644 "locale/$lang/LC_MESSAGES/praya.mo" "$EXT/locale/$lang/LC_MESSAGES/"
done

echo "Staged $UUID into $DEST"
