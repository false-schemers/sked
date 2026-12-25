This directory is a source snapshot of WebUI 2.4.2 with one small patch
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

Do not make other edits to these files. To update, replace the snapshot
wholesale (bump WEBUI_VERSION in the Makefile/NMAKEFILE and re-copy from the
new tag), then reapply the patches from the repository root:
  git apply vendor/webui/patches/0001-old-windows-notice.patch
`nmake /f NMAKEFILE test` fails if the patch is missing.
