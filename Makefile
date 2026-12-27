# Makefile — build Sked on Linux and macOS (GNU make)
#
#   make            build ./sked  (fully offline — uses the vendored WebUI
#                   source snapshot in vendor/webui/)
#   make run        build (if needed) and run ./sked
#   make test       run the unit tests (the tokenizer/grammar ones need node)
#   make package    pack ./sked and everything it needs to run into
#                   sked-<version>.tar.gz (the version is in ./VERSION)
#   make clean      remove build outputs
#
# WebUI is the only dependency and is vendored in this repository
# (vendor/webui/, a slightly patched snapshot of WebUI 2.4.2, MIT license),
# so a plain `make` works with no network access.
#
# Windows/MSVC users: see NMAKEFILE (nmake /f NMAKEFILE).

# NOTE: keep these assignments free of trailing spaces/comments — GNU make
# preserves whitespace before an inline '#' as part of the value.
WEBUI_SRC     ?= vendor/webui
BUILDDIR      ?= build
TARGET        := sked

CC     ?= cc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra

.DEFAULT_GOAL := all

# ---- platform detection ----------------------------------------------------
UNAME_S := $(shell uname -s)

ifeq ($(UNAME_S),Darwin)
  PLATFORM := macos
  # macOS: dlopen lives in libSystem; no -ldl needed
  LDFLAGS  := -lpthread -lm
else ifeq ($(UNAME_S),Linux)
  PLATFORM := linux
  LDFLAGS  := -lpthread -lm -ldl
else
  PLATFORM := unknown
  LDFLAGS  := -lpthread -lm
endif

# ---- WebUI ------------------------------------------------------------------
# A static library built from the vendored source snapshot.

WEBUI_INC := $(WEBUI_SRC)/include
WEBUI_LIB := $(BUILDDIR)/libwebui-2-static.a

$(WEBUI_LIB): $(BUILDDIR)/webui.o $(BUILDDIR)/civetweb.o
	ar rc $@ $^
	ranlib $@

$(BUILDDIR)/webui.o: $(WEBUI_SRC)/src/webui.c $(WEBUI_SRC)/include/webui.h \
    $(WEBUI_SRC)/bridge/webui_bridge.h $(WEBUI_SRC)/src/civetweb/civetweb.h | $(BUILDDIR)
	$(CC) -O2 -w -DNO_SSL -I$(WEBUI_INC) -c -o $@ $<

# Flags mirror WebUI's own GNUmakefile (civetweb, no TLS, websocket on).
$(BUILDDIR)/civetweb.o: $(WEBUI_SRC)/src/civetweb/civetweb.c $(WEBUI_SRC)/src/civetweb/civetweb.h | $(BUILDDIR)
	$(CC) -O2 -w -DNDEBUG -DNO_CACHING -DNO_CGI -DUSE_WEBSOCKET -DNO_SSL \
	    -I$(WEBUI_INC) -I$(WEBUI_SRC)/src/civetweb -c -o $@ $<

$(BUILDDIR):
	mkdir -p $(BUILDDIR)

# ---- targets ---------------------------------------------------------------

all: $(TARGET)

$(TARGET): src/main.c src/config.c src/config.h src/utf8file.h $(WEBUI_LIB) | check-webui
	$(CC) $(CFLAGS) -I$(WEBUI_INC) -o $@ src/main.c src/config.c $(WEBUI_LIB) $(LDFLAGS)
	@echo "Built ./$(TARGET) — run it: ./$(TARGET) [files...]"

check-webui:
	@if [ ! -f "$(WEBUI_INC)/webui.h" ]; then \
	    echo "Error: no WebUI found."; \
	    echo "  Expected the vendored snapshot in '$(WEBUI_SRC)/' (part of this repo)."; \
	    exit 1; \
	fi

run: $(TARGET)
	./$(TARGET)

test:
	node test/run-tests.js
	node test/search-test.js
	node test/indent-test.js
	node test/textmate-test.js
	node test/preview-test.js
	node test/characters-test.js
	@mkdir -p $(BUILDDIR)
	$(CC) $(CFLAGS) -o $(BUILDDIR)/config-test test/config-test.c src/config.c
	./$(BUILDDIR)/config-test
	$(CC) $(CFLAGS) -I$(WEBUI_SRC)/include -o $(BUILDDIR)/native-test test/native-test.c src/config.c
	./$(BUILDDIR)/native-test $(BUILDDIR)

# A folder that runs from anywhere: unpack it and start the sked in it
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
	mkdir -p "$(BUILDDIR)/$(PACKAGE)/vendor"
	cp -R vendor/markdown-it "$(BUILDDIR)/$(PACKAGE)/vendor/"
	cp $(WEBUI_SRC)/LICENSE "$(BUILDDIR)/$(PACKAGE)/LICENSE-WebUI"
	chmod -R u=rwX,go=rX "$(BUILDDIR)/$(PACKAGE)"
	COPYFILE_DISABLE=1 tar $(TAR_OWNER) -czf "$(PACKAGE).tar.gz" -C "$(BUILDDIR)" "$(PACKAGE)"
	rm -rf "$(BUILDDIR)/$(PACKAGE)"
	@echo "Packed $(PACKAGE).tar.gz"

clean:
	rm -f $(TARGET)
	rm -rf $(BUILDDIR)

.PHONY: all check-webui run test package clean
