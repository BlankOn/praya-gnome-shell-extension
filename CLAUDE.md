# Praya GNOME Shell Extension

@AGENTS.md

## Version Bumping

When bumping the version, update **all three** places:

1. **`constants.js`** — `export const VERSION = 'x.y.z';`
2. **`debian/changelog`** — add a new entry at the top with the new version `praya-gnome-shell-extension (x.y.z-1)`
3. **`praya-preferences.py`** — `VERSION = 'x.y.z'`

## Translations

When adding or modifying UI strings, always maintain both **English** and **Bahasa Indonesia** translations:

- Wrap strings with `_('...')` for translation support
- Update **`po/id.po`** with the corresponding Bahasa Indonesia translation

## Tests

Run the unit tests with:

```
make test
```

This runs the Node tests for the JS helpers (`*.test.js` via `node --test`)
and the Python `unittest` suite (`test_*.py`). The pure start-button logic
lives in **`startButton.js`** so it can be tested without GNOME Shell.

## Contributors

The "About Praya" preferences page lists the project's contributors. The list
is generated from git history by **`tools/gen-contributors.py`** into the
committed module **`contributors.py`** (`make contributors`). Names and
e-mails are taken from the git author fields and ordered by commit count.
Regenerate and commit it whenever a new person contributes; packaging copies
the file as-is, so builds from a tarball (no `.git`) still work.

This is automated by the committed git hook **`.githooks/pre-commit`**, which
regenerates `contributors.py` and stages it on every commit. Enable it once
per clone with **`make hooks`**. Bypass a single commit with
`git commit --no-verify`.

Author names are normalized by **`.mailmap`** (for example the old `sendz`
now shows as `Sendy Aditya Suryana`). Update `.mailmap` when someone changes
their display name, then run `make contributors`.

## Build variants

The extension ships in two variants built from one source tree:

- **BlankOn** (default) — uuid `praya@blankonlinux.id`, keeps the BlankOn
  branding, the "Default logo" start-button option, and the distro-specific
  packaging (gschema override, per-user updater, autostart).
- **Generic** — uuid `praya-generic@blankonlinux.id`, no BlankOn branding, no
  "Default logo" option, start button defaults to an "Applications" icon+text.

Select the variant at build time with the `PRAYA_GENERIC=1` environment flag.

The variant is baked in by the generator **`tools/gen-distro.sh`**, which
renders the templates **`distro.js.in`**, **`distro.py.in`** and
**`metadata.json.in`** into the git-ignored **`distro.js`**, **`distro.py`**
and **`metadata.json`**. Source files import the variant values
(`IS_GENERIC`, `UUID`, `HAS_BLANKON_ABOUT`, `START_BUTTON_MODES`,
`DEFAULT_START_BUTTON`) from those generated modules.

Local development targets have `-generic` counterparts that set
`PRAYA_GENERIC=1`:

```
make run-generic
make run-mutter-devkit-generic
make install-user-generic
make install-system-generic
make test-generic
make distro / distro-generic
```

Always run `make distro` (or `distro-generic`) before the `run*`/`install*`/
`test*` targets; they depend on it. Debian builds two binary packages
(`praya-gnome-shell-extension` and `praya-gnome-shell-extension-generic`) from
the same source via `debian/install-extension.sh`.
## Installing for testing in a real session

- **`make install-user`** copies the working tree to
  `~/.local/share/gnome-shell/extensions/<uuid>` and stamps
  `.installed-version` with the installed package version. Without that stamp
  the packaged autostart updater (`debian/praya-update-user.sh`) replaces the
  copy with the packaged one at the next login.
- **`make install-system`** (run as your normal user; it calls `sudo` itself,
  via **`tools/install-system.sh`**) installs over the Debian package's files
  in `/usr/share`, using `debian/install-extension.sh` for the same file set,
  plus the BlankOn updater and gschema override. It then refreshes the
  per-user copy, which GNOME Shell prefers over the system one. The next
  package upgrade overwrites these files.

## AI agents in the panel

The pill in the panel that shows running AI agents. Praya only listens:
questions are answered in the agent's own window, never in the panel.

- **`agentList.js`**: pure state and ordering, tested by `agentList.test.js`.
  What waits for the user is first, then what is running, then what ended:
  at the top of the list, as the rightmost icon of the pill, and for its name.
- **`agentService.js`**: the D-Bus service agents report to, and finding their
  window. It stays alive while the screen is locked, when GNOME turns
  extensions off. It saves the list in `~/.local/state/praya/agents.json` and
  restores it at login. Logging out ends the sessions just before the shell, so
  the file keeps those that ended in the last minute.
- **`agentPill.js`**: the pill and its list. It has an icon for each agent
  in the list. With several agents it shows the name of each
  for 5 seconds, unless one waits for the user. Agents that ended stay in the
  list until removed with their × button, or until their session ends. The pill is visible while
  sharing the screen, so it never shows the text of a question. Beside the notch
  it shows less when there is no room (`fit()`, calculated in
  `agentPillLayout.js`, tested).
- **`agentMenu.js`**: the list as a regular GNOME menu, and
  **`agentExpansion.js`**: the top bar growing into the list, like a notch
  (geometry in `agentExpansionLayout.js`, tested), used with
  `nextGenPreview`. Both have the same functions. A click opens the list. With
  `agentsHoverActivate` (off by default) hovering does too, without a grab, as
  that would take the keyboard from the app in use; a click then pins it.
- **`marquee.js`**: the scrolling text of the pill (30 characters at most).
- **`agents/`**: the Claude Code plugin, the MCP server for Claude Chat
  (`claude-chat/`, tested by `test_praya_agent_mcp.py`) and the D-Bus API
  (`agents/README.md`), tested by `test_praya_agent_hook.py`. The hook must never print anything or
  fail, as that could change what Claude does.

"AI Agents in the Panel" on the AI page of the preferences runs the
commands of Claude Code that add the plugin, with the folder as it is installed
(`_install_agent_plugin()`, tested), copies the instructions for Claude Chat
and opens `agents/README.md`: keep it in step with that file. Its switch for
Claude Chat adds Praya to the MCP servers in the
settings of the Claude app, or takes it out (`_set_chat_connected()`, tested):
all else in that file must stay, and a file that is not understood is left
alone.

Icons in `assets/agent-*-symbolic.svg` must be filled shapes: GNOME recolours
symbolic icons by their fill, which turns outlines drawn with a stroke solid.

## AI chat

The chat with an AI provider, with tools. Enter in the menu's search opens it
when nothing was found, and so does the right Super key, when it is pressed
(`_setupChatKey()` in `extension.js`: `grab_accelerator()` of the key alone;
where that fails Mutter's `locate-pointer-key`, which only tells a tap when the
key is let go). A tap closes an open chat. The key can be the right Alt or
Ctrl instead (`chatKey` in `chatbot.json`, "AI Hot Key" in the preferences): as
those are held for shortcuts, they only act when tapped alone. Mutter gets that
key by its place on the keyboard (`tapKey()` in `chatVoice.js`), as its name
is missing in layouts where the right Alt is AltGr. That key also brings back a chat that was closed; the start button
and the left Super key always open the menu.

- **`chatbotEndpoint.js`**: pure requests and replies of both protocols (OpenAI
  and Anthropic), tools included, tested. **`chatbot.js`**: the settings and the
  HTTP request.
- **`chatSession.js`**: pure, tested: asks the model, runs the tools it wants
  and gives it the results. It belongs to the indicator, so it goes on while
  the chat is closed. Every call waits for the user, except tools marked
  `readOnly`; "Allow in this chat" is not offered for tools marked `alwaysAsk`
  (the terminal, shutting down...). With `autonomous` in `chatbot.json`
  (off by default) no call waits, except tools marked `mustAsk` (sending a
  mail), which wait for the user whatever the mode. Such a tool can name an
  `alternative` that the user picks instead ("Open as Draft"). Each call of the model must get a result in
  the history, also when stopped or denied, or the provider refuses the chat.
  A model of Anthropic also refuses its earlier thoughts once the instructions
  or the tools are not what they were: so nothing in `getSystemPrompt()` may
  change while a chat goes on, and the time goes with each message instead
  (`getStamp`). Where they changed all the same (tools turned on or off), the
  thoughts are taken out and it is asked again (`dropThinking()` in
  `chatbotEndpoint.js`).
- **`chatHistory.js`**: pure, tested: the past chats (50 at most) as kept in
  `~/.local/state/praya/chats.json`, which only the user can read. A chat is
  kept whenever it has answered; `ChatHistoryFile` in `chatbot.js` writes it.
  The chat used last is gone on with after logging in (`chatToResume()`); a
  new one only starts when the user asks for it. The view shows the last 20
  messages, and 20 more each time it is scrolled to the top (`_showOlder()`).
  The list of past chats has a button that removes them all, after a question
  (`_askToClear()`): the open chat goes too, and a new one takes its place.
- **`chatTools.js`**: the D-Bus client of the tools. They run in
  **praya-service** (its service `tools`: internet search, terminal, GNOME desktop, the calendars of GNOME (with a Google Meet link
  for a new event in a calendar of a Google account) and its to-do lists,
  contacts, mail (sending asks each time), system updates, MCP servers
  from `~/.config/praya/mcp.json`), never in the shell. Which are on is in
  `chatbot.json` (`tools`), all off by default. A new group needs its key in
  `toolSources` (`chatbot.js`), `SOURCE_NAMES` (`chatTools.js`) and `AI_TOOLS`
  (`praya-preferences.py`).
- **`chatWindow.js`**: the window: with `nextGenPreview` a big notch in the
  middle of the panel that the menu turns into (`chatWindowLayout.js`, tested),
  otherwise a card. **`chatView.js`**: what is in it.
  **`chatMarkdown.js`**: Markdown to Pango markup, pure, tested: the markup must
  always be valid, as Pango shows nothing otherwise.

- **`chatLocalTools.js`**: pure, tested: the tools that the shell runs itself
  (`SHELL_TOOLS`, run by `_shellToolForChat()` in `indicator.js`): the search
  of the menu (`gnome_search_files`, through `searchProviders.js`), the
  windows and workspaces, and a picture of the screen without the chat on it
  (the chat folds away, the screen flashes, the chat opens again),
  which the model gets as an image after the results (`images` of a result,
  in `chatSession.js`). And which tools open a window: the chat closes once the AI has answered after
  one of those, or after a window showed up while a tool ran. After a
  tool that adds, changes or removes an event the calendar app is shown, on
  the day of the event.
- **`chatVoice.js`**: pure, tested: the timing of the voice input, which is
  off unless `voiceInput` in `chatbot.json` is on ("Voice Input" in the
  preferences). praya-service
  records (`RecordStart`, `RecordStop`, the signal `RecordLevel`), the shell
  sends the file to OpenAI for the text (`transcribe()` in `chatbot.js`, which
  needs the key of OpenAI whatever provider the chat uses) and sends that as
  the message, without a look at it first. The language is guessed unless
  `voiceLanguage` in `chatbot.json` names it; text in letters foreign to the
  desktop's language is asked again in that language. The mic button starts it, and so
  does holding the key of the chat for 750 ms, from the press that opens it
  or on an open chat (`_pollHold()` in `chatView.js`:
  the state of the modifiers is all that can be seen of a held key, so left and
  right are the same there; for the right Super key the shell tells its press,
  so the left one, held without that, starts nothing: `countsAsHold()`). `web_search` uses the provider's own search where
  it has one (`search()` in `chatbot.js`), otherwise praya-service.

- **`chatImages.js`**: pure, tested: images and files. An image pasted into
  the input (Ctrl+V, also copied image files) goes with the message: it is
  kept as a file that only the user can read (`ChatImages` in `chatbot.js`,
  `~/.local/state/praya/chat-images`), and read into the request when it is
  sent. In an answer `![..](path)` alone on a line is shown as the image, and
  `[..](path)` alone on a line as a button that opens the file. An image on
  the internet is fetched only when the user clicks: its address could carry
  what should stay on the computer. The request names Praya as the client, as
  some servers refuse one without a name.

The provider "Claude Code" (experimental) is no server: the chat runs the
`claude` command of the user (`_askClaudeCode()` in `chatbot.js`), which
answers with the sign-in it has. Praya never sees that sign-in. Claude Code
gets none of its own tools. It only uses tools it has as functions, so the chat
starts the MCP server **`agents/praya-chat/praya-chat-tools.py`** with it
(tested by `test_praya_chat_tools.py`), which lists the tools of the chat and
runs none: it writes each call down, and the chat runs them as for any
provider (`buildCliRequest()`, `parseCliCalls()`, `parseCliResponse()`,
tested). The command line takes no images, so that server also shows those
of the chat: a turn names them by number, and Claude Code asks for one with
`look_at_image`, which reads no other file (`cliImages()`). Whether Anthropic
allows this with a subscription is not settled: ask before it is released as
more than an experiment.

The model is chosen in the bar of the input (`chooseModel()`), which writes
`chatbot.json`: among those of every provider that is set up
(`modelChoices()`), as each provider keeps its own key. When a provider
retires a model, replace it in `PROVIDERS` (also in `praya-preferences.py`)
and add it to `RETIRED_MODELS` in both, so that a kept choice moves on. The
provider "OpenCode" lists the free models of OpenCode, DeepSeek first: only
those of the OpenAI protocol, and none its documentation says not to give
personal data (`https://opencode.ai/docs/zen/`). These change often. The
provider "OpenRouter" lists a few of the models of
`https://openrouter.ai/api/v1/models`, which needs no key to read: those that
cost nothing first. The voice input is
locked in the preferences while OpenAI has no key (`canTranscribe()`). A part of an answer can be selected and copied, with the popup
or Ctrl+C. Ctrl and a click open a link of an answer.

What a tool is going to do is shown in full and as plain text
(`revealHidden()`), never as markup. Answer buttons do nothing in their first
half second, and the input keeps the keyboard, so that no key or click meant
for something else allows a command.

## Menus that grow out of the top bar

The notch style is behind **`nextGenPreview`** ("Next Gen Praya Preview" in
the preferences), off by default. When it is off all menus in the panel must
look and work as GNOME's own. `_applyNextGen()` in `extension.js` switches it
without a restart.

**`barMenu.js`** changes how the menus in GNOME's panel (quick settings, the
calendar, app indicators, other extensions) are placed, drawn and animated, so
that they are one shape with the panel, like the list of agents. The taskbar
uses it for its right-click and group menus. The shape and its timing are in
**`notchShape.js`**: its corners start almost circular and become less round as
it opens (`openingRadius()`), and `contentInsets()` keeps the content inside
them. It relies on private parts of GNOME's `BoxPointer` (`_reposition`,
`open`, `close`): check those for each GNOME version.

**`bannerNotch.js`** gives the banner of a notification the same shape, with
a bell at its top. GNOME still shows and hides the banner: the shape follows
where GNOME slides it (`bannerNotchLayout.js`, tested). While it slides the
banner is laid out anew for each frame, so only its size and how far down it
is are used. It relies on `_bannerBin` and `_banner` of GNOME's message tray:
check those for each GNOME version. With the panel hidden or at the bottom the
banner is GNOME's own.

Only one of these is open at a time: the chat, the list of agents and the
banner of a notification tell **`openNotches.js`** (pure, tested) when they
open, which closes the others. The banner also closes an open menu of the
panel, and goes away itself when the chat or the list of agents opens.

**`menuNotch.js`** does the same for the Praya menu. It is then only as tall
as its content (`_fitPanelHeight()` in `indicator.js`, calculated in
`menuLayout.js`, tested). Call that whenever the content changes.

## The floating panel around the notch

With `taskbarAvoidNotch` and `floatingPanel` the panel is in two pieces beside
the notch, with the round corners of the display. **`splitPanel.js`** draws
them behind the panel, whose own background is transparent then: use
`getPanelColor()` for its colour. A menu that would reach past a round end of the
panel, or leave a thin gap to the edge of the screen, is put in line with it
(`joinPanelEnds()`). Look nothing up about the layout while
drawing, as that crashed the shell.

The real notch and corners are a little smaller than the system says
(`NOTCH_EXCESS` and `CORNER_EXCESS` in `notch.js`, measured on one MacBook
Air). "Macbook" in the preferences adds the user's own pixels to that
(`adjustNotch()`, 0 is the default). That page is only there on a MacBook Pro or
Air (`_is_macbook()`, which looks where fastfetch does).

## App indicators over the limit

With `appIndicatorLimit` (1 to 3, 0 shows all) **`appindicator/overflow.js`**
hides the app indicators that came last behind an arrow. Clicking it expands
them to the left, the arrow staying the leftmost, and they collapse after 5 seconds without use. Which ones is
in **`appindicator/limit.js`**, tested. Hide the `container` of a button, never
the button: its app shows and hides that, and hiding it drops its menu.

## Kancil

Kancil (Praya for children, repository `kancil-gnome-shell-extension`) is
a fork of this extension. Both may be installed, but only one may be on:
**`rivals.js`** (the same file is in Kancil) keeps whichever was turned on
last, the one further down `enabled-extensions`, and turns the other off.
After an update, `praya-update-user.sh` does not turn Praya on when Kancil
is on.

## The overview

**`overviewPanel.js`** shows the Praya menu in GNOME's overview. It also shows
the row of workspaces at the top from two workspaces on (`_keepThumbnails()`):
GNOME only does from three. **`taskbarSlide.js`** moves the taskbar along with
the desktop while switching workspaces: outside of the overview by the
desktops GNOME slides, in it by how far the workspaces are scrolled
(`_workspaceAdjustment`, a private part of GNOME: check it for each version).
When the slide ends the taskbar is made anew before it takes over, and where
the workspace that arrived is not the current one yet, its row stays until it
is (`_finish()`): otherwise the windows of the old workspace show for a frame.
In the overview GNOME slows the scrolling down towards its end and only then
makes the workspace the current one, so `_finish()` is called for several
frames: only the first starts the wait.

## Preferences

**`praya-preferences.py`** lists its pages at the side, as the settings of
GNOME do (`_build_layout()`, an `Adw.NavigationSplitView`); `add()` puts a
page in the list.

"About Praya" also credits the work of others that Praya or praya-service has
taken in (`CREDITS`): add to it whenever code of another project comes in.
