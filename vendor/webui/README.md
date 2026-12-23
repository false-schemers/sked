This directory is an UNMODIFIED source snapshot of WebUI 2.4.2
(git tag "2.4.2", https://github.com/webui-dev/webui), vendored so that
Sked builds completely offline — no downloads needed.

Copied verbatim from the release tag:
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
own build files, examples and docs are omitted. Do not edit these files —
update the snapshot wholesale instead (bump WEBUI_VERSION in the
Makefile/NMAKEFILE and re-copy from the new tag).
