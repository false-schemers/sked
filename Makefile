# Makefile — build Sked on Linux and macOS (GNU make)
#
#   make            build ./sked  (fully offline — uses the vendored WebUI
#                   source snapshot in vendor/webui/)
#   make webui      OPTIONAL: download a prebuilt WebUI release for this
#                   platform into ./webui/ (used instead of the vendored
#                   source when present — slightly faster builds)
#   make run        build (if needed) and run ./sked
#   make test       run the unit tests (the tokenizer/grammar ones need node)
#   make package    pack ./sked and everything it needs to run into
#                   sked-<version>.tar.gz (the version is in ./VERSION)
#   make clean      remove build outputs (keeps vendored/prebuilt WebUI)
#   make distclean  remove build outputs and the downloaded ./webui/
#
# WebUI is the only dependency and is vendored in this repository
# (vendor/webui/, a slightly patched snapshot of WebUI 2.4.2, MIT license),
# so a plain `make` works with no network access.
#
# Windows/MSVC users: see NMAKEFILE (nmake /f NMAKEFILE).

WEBUI_VERSION ?= 2.4.2
# NOTE: keep these assignments free of trailing spaces/comments — GNU make
# preserves whitespace before an inline '#' as part of the value.
WEBUI_DIR     ?= webui
WEBUI_SRC     ?= vendor/webui
BUILDDIR      ?= build
TARGET        := sked

CC     ?= cc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra

.DEFAULT_GOAL := all

# ---- platform detection ----------------------------------------------------
UNAME_S := $(shell uname -s)
UNAME_M := $(shell uname -m)

ifeq ($(UNAME_S),Darwin)
  PLATFORM := macos
  # macOS: dlopen lives in libSystem; no -ldl needed
  LDFLAGS  := -lpthread -lm
  ifeq ($(UNAME_M),arm64)
    WEBUI_ASSET := webui-macos-clang-arm64.zip
  else
    WEBUI_ASSET := webui-macos-clang-x64.zip
  endif
else ifeq ($(UNAME_S),Linux)
  PLATFORM := linux
  LDFLAGS  := -lpthread -lm -ldl
  ifeq ($(UNAME_M),aarch64)
    WEBUI_ASSET := webui-linux-gcc-arm64.zip
  else ifneq (,$(filter arm%,$(UNAME_M)))
    WEBUI_ASSET := webui-linux-gcc-arm.zip
  else
    WEBUI_ASSET := webui-linux-gcc-x64.zip
  endif
else
  PLATFORM := unknown
  LDFLAGS  := -lpthread -lm
  WEBUI_ASSET :=
endif

WEBUI_URL := https://github.com/webui-dev/webui/releases/download/$(WEBUI_VERSION)/$(WEBUI_ASSET)

# ---- WebUI resolution ------------------------------------------------------
# Preferred: a prebuilt static library in WEBUI_DIR (from `make webui`,
# either unpacked-release layout or source-checkout dist/ layout).
# Default:   build the static library from the vendored source snapshot.

HAVE_PREBUILT :=
ifneq ($(wildcard $(WEBUI_DIR)/include/webui.h),)
  ifneq ($(wildcard $(WEBUI_DIR)/libwebui-2-static.a),)
    HAVE_PREBUILT := 1
    WEBUI_INC := $(WEBUI_DIR)/include
    WEBUI_LIB := $(WEBUI_DIR)/libwebui-2-static.a
  else ifneq ($(wildcard $(WEBUI_DIR)/dist/libwebui-2-static.a),)
    HAVE_PREBUILT := 1
    WEBUI_INC := $(WEBUI_DIR)/include
    WEBUI_LIB := $(WEBUI_DIR)/dist/libwebui-2-static.a
  endif
endif

ifeq ($(HAVE_PREBUILT),)
  WEBUI_INC := $(WEBUI_SRC)/include
  WEBUI_LIB := $(BUILDDIR)/libwebui-2-static.a

$(WEBUI_LIB): $(BUILDDIR)/webui.o $(BUILDDIR)/civetweb.o
	ar rc $@ $^
	ranlib $@

$(BUILDDIR)/webui.o: $(WEBUI_SRC)/src/webui.c $(WEBUI_SRC)/include/webui.h | $(BUILDDIR)
	$(CC) -O2 -w -DNO_SSL -I$(WEBUI_INC) -c -o $@ $<

# Flags mirror WebUI's own GNUmakefile (civetweb, no TLS, websocket on).
$(BUILDDIR)/civetweb.o: $(WEBUI_SRC)/src/civetweb/civetweb.c $(WEBUI_SRC)/src/civetweb/civetweb.h | $(BUILDDIR)
	$(CC) -O2 -w -DNDEBUG -DNO_CACHING -DNO_CGI -DUSE_WEBSOCKET -DNO_SSL \
	    -I$(WEBUI_INC) -I$(WEBUI_SRC)/src/civetweb -c -o $@ $<

$(BUILDDIR):
	mkdir -p $(BUILDDIR)
endif

# ---- targets ---------------------------------------------------------------

all: $(TARGET)

$(TARGET): src/main.c src/config.c src/config.h src/utf8file.h $(WEBUI_LIB) check-webui
	$(CC) $(CFLAGS) -I$(WEBUI_INC) -o $@ src/main.c src/config.c $(WEBUI_LIB) $(LDFLAGS)
	@echo "Built ./$(TARGET) — run it from the repository root: ./$(TARGET) [files...]"

check-webui:
	@if [ ! -f "$(WEBUI_INC)/webui.h" ]; then \
	    echo "Error: no WebUI found."; \
	    echo "  Expected the vendored snapshot in '$(WEBUI_SRC)/' (part of this repo), or"; \
	    echo "  a prebuilt release in '$(WEBUI_DIR)/' (run 'make webui')."; \
	    exit 1; \
	fi

# OPTIONAL: download and unpack a prebuilt WebUI release for this platform.
webui:
	@if [ -z "$(WEBUI_ASSET)" ]; then \
	    echo "No prebuilt WebUI asset known for $(UNAME_S)/$(UNAME_M);"; \
	    echo "the vendored source build (plain 'make') works regardless."; \
	    exit 1; \
	fi
	curl -fL -o webui.zip "$(WEBUI_URL)"
	unzip -qo webui.zip
	rm -rf "$(WEBUI_DIR)"
	mv "$(WEBUI_ASSET:.zip=)" "$(WEBUI_DIR)"
	rm -f webui.zip
	@echo "WebUI $(WEBUI_VERSION) unpacked into ./$(WEBUI_DIR)/ (plain 'make' will now use it)"

run: $(TARGET)
	./$(TARGET)

test:
	node test/run-tests.js
	@mkdir -p $(BUILDDIR)
	$(CC) $(CFLAGS) -o $(BUILDDIR)/config-test test/config-test.c src/config.c
	./$(BUILDDIR)/config-test
	$(CC) $(CFLAGS) -I$(WEBUI_SRC)/include -o $(BUILDDIR)/native-test test/native-test.c src/config.c
	./$(BUILDDIR)/native-test $(BUILDDIR)

# A folder that runs from anywhere: unpack, cd into it, ./sked
# (tr: the working copy may have Windows line endings)
VERSION := $(shell tr -d ' \r\n' < VERSION)
PACKAGE := sked-$(VERSION)
# keep the name of whoever builds the package out of the archive
ifeq ($(PLATFORM),macos)
  TAR_OWNER := --uid 0 --gid 0 --uname root --gname root
else
  TAR_OWNER := --owner=root:0 --group=root:0
endif

package: $(TARGET)
	@if [ -z "$(VERSION)" ]; then echo "Error: ./VERSION is missing or empty."; exit 1; fi
	rm -rf "$(BUILDDIR)/$(PACKAGE)" "$(PACKAGE).tar.gz"
	mkdir -p "$(BUILDDIR)/$(PACKAGE)"
	cp -R $(TARGET) ui grammars themes docs README.md LICENSE VERSION "$(BUILDDIR)/$(PACKAGE)/"
	cp $(WEBUI_SRC)/LICENSE "$(BUILDDIR)/$(PACKAGE)/LICENSE-WebUI"
	chmod -R u=rwX,go=rX "$(BUILDDIR)/$(PACKAGE)"
	COPYFILE_DISABLE=1 tar $(TAR_OWNER) -czf "$(PACKAGE).tar.gz" -C "$(BUILDDIR)" "$(PACKAGE)"
	rm -rf "$(BUILDDIR)/$(PACKAGE)"
	@echo "Packed $(PACKAGE).tar.gz"
ifneq ($(HAVE_PREBUILT),)
	@echo "Note: built with the prebuilt WebUI in ./$(WEBUI_DIR)/, without Sked's patches to it."
endif

clean:
	rm -f $(TARGET)
	rm -rf $(BUILDDIR)

distclean: clean
	rm -rf "$(WEBUI_DIR)" webui.zip

.PHONY: all check-webui webui run test package clean distclean
