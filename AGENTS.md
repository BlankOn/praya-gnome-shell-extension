# Praya GNOME Shell Extension: rules for coding agents

**`CLAUDE.md`** has the rest of the project's rules (version bumps,
translations, tests, build variants). Read it too.

## GNOME compatibility

Praya must always work on **at least two GNOME versions** from the same
source. For now these are **GNOME 50 and GNOME 51**. Update this section when
the supported versions change.

- **Check every GNOME API you use against all supported versions**, above all
  the private ones (names starting with `_`) and the Clutter, St, Meta and
  Shell calls. Compare the shell's source at each version's tag, for example
  `https://gitlab.gnome.org/GNOME/gnome-shell/-/tree/50.0/js/ui`. Working on
  the version you run says nothing about the other one.
- **Test for the feature, not for the version number**, and keep a way that
  works where it is missing:

  ```js
  if (text.set_input_interceptor) {
      // GNOME 51 and later
  } else {
      // GNOME 50
  }
  ```

- **Clean up when something fails halfway.** A leftover invisible actor takes
  the clicks meant for the top bar. In 0.1.54, one function missing in GNOME 50
  hid the panel in the overview and blocked the start button.
- **Test on each supported version before a release.** If you could not, say
  which version is untested.
- Do not drop a supported version unless the maintainer asks for it. When the
  versions change, also update `shell-version` in **`metadata.json.in`** and
  the `gnome-shell` dependency in **`debian/control`**.
