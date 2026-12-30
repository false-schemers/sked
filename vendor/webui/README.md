This directory is a source snapshot of WebUI 2.4.2 with five small patches
(git tag "2.4.2", https://github.com/webui-dev/webui), vendored so that
Sked builds completely offline — no downloads needed.

Copied from the release tag:
  LICENSE              WebUI's MIT license (Civetweb, embedded in src/civetweb/,
                       is also MIT; its license text is in the file headers)
  include/webui.h      public C API header
  include/webui.hpp    public C++ wrapper header (unused by Sked)
  src/webui.c          the WebUI library
  src/civetweb/        the embedded Civetweb HTTP server used by WebUI
  bridge/              the JS bridge client embedded into webui.c
                       (webui_bridge.h is #included by src/webui.c; the
                       remaining files are its sources, kept for completeness)

Only the files needed to build the static library are included; WebUI's
own build files, examples and docs are omitted.

Patches (already applied to the sources; marked "[Sked patch]" there):
  patches/0001-old-windows-notice.patch
      On Windows 7, 8 and 8.1 start Chromium-based browsers with --test-type.
      They would otherwise open every session with a bar saying that updates
      need a newer Windows. Nothing changes on Windows 10 and later or on
      other systems.
  patches/0002-start-offscreen.patch
      Adds webui_set_start_offscreen(): Chromium-based browsers open the
      window below all screens, so that src/main.c can show it when the page
      is complete, and paint it there as usual. (webui_set_position() does not
      allow such a position, and the page would move the window back by itself.)
  patches/0003-ipv4-address.patch
      Open pages as http://127.0.0.1 instead of http://localhost. The server
      listens on the IPv4 address only, but localhost is tried over IPv6 first,
      and Vivaldi then waits 0.3 seconds for every new connection.
  patches/0004-disabled-features.patch
      Adds webui_set_disabled_features(): Chromium-based browsers start without
      the features it names, such as Edge's offers to write the text.
  patches/0005-browser-exist.patch
      Adds webui_browser_exist() and webui_get_best_browser(), which WebUI 2.5
      has under the same names, for the list of sked --pick-engine.

Do not make other edits to these files. To update, replace the snapshot
wholesale (re-copy from the new tag), then reapply the patches from the repository root:
  git apply vendor/webui/patches/0001-old-windows-notice.patch
  git apply vendor/webui/patches/0002-start-offscreen.patch
  git apply vendor/webui/patches/0003-ipv4-address.patch
  git apply vendor/webui/patches/0004-disabled-features.patch
  git apply vendor/webui/patches/0005-browser-exist.patch
`nmake /f NMAKEFILE test` fails if a patch is missing.
