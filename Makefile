# Makefile — build Sked on Linux and macOS (GNU make)
#
#   make            build ./sked  (needs WebUI, see below)
#   make webui      download the prebuilt WebUI release for this platform
#   make run        build (if needed) and run ./sked
#   make test       run the tokenizer/grammar unit tests (needs node)
#   make clean      remove build outputs
#
# WebUI is the ONLY dependency. Either:
#   1. run `make webui`  — downloads the official prebuilt static library
#      for your platform into ./webui/ (requires curl and unzip), or
#   2. download a release yourself from https://github.com/webui-dev/webui/releases
#      unpack it to ./webui/  (so that ./webui/include/webui.h exists), or
#   3. point WEBUI_DIR at an existing build:
#        make WEBUI_DIR=/path/to/webui
#      Both layouts are understood: an unpacked release (lib in WEBUI_DIR/)
#      and a source checkout built with its own GNUmakefile (lib in WEBUI_DIR/dist/).
#
# Windows/MSVC users: see NMAKEFILE (nmake /f NMAKEFILE).

WEBUI_VERSION ?= 2.4.2
WEBUI_DIR     ?= webui
TARGET        := sked

CC     ?= cc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra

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

# Accept both an unpacked release (lib next to include/) and a source
# checkout built in place (lib in dist/).
WEBUI_LIB_DIR := $(WEBUI_DIR)
ifneq ($(wildcard $(WEBUI_DIR)/dist/libwebui-2-static.a),)
  WEBUI_LIB_DIR := $(WEBUI_DIR)/dist
endif

# ---- targets ---------------------------------------------------------------

all: $(TARGET)

$(TARGET): src/main.c check-webui
	$(CC) $(CFLAGS) -I$(WEBUI_DIR)/include -o $@ src/main.c \
	    -L$(WEBUI_LIB_DIR) -lwebui-2-static $(LDFLAGS)
	@echo "Built ./$(TARGET) — run it from this directory: ./$(TARGET) [files...]"

check-webui:
	@if [ ! -f "$(WEBUI_DIR)/include/webui.h" ]; then \
	    echo "Error: WebUI headers not found in '$(WEBUI_DIR)/'."; \
	    echo "  run 'make webui' to download WebUI $(WEBUI_VERSION) for $(PLATFORM)/$(UNAME_M),"; \
	    echo "  or set WEBUI_DIR=/path/to/an/unpacked/WebUI/release"; \
	    exit 1; \
	fi
	@if [ ! -f "$(WEBUI_LIB_DIR)/libwebui-2-static.a" ]; then \
	    echo "Error: libwebui-2-static.a not found in '$(WEBUI_LIB_DIR)/'."; \
	    exit 1; \
	fi

# Download and unpack the official prebuilt WebUI release for this platform.
webui:
	@if [ -z "$(WEBUI_ASSET)" ]; then \
	    echo "No prebuilt WebUI asset known for $(UNAME_S)/$(UNAME_M);"; \
	    echo "build WebUI from source: https://github.com/webui-dev/webui"; \
	    exit 1; \
	fi
	curl -fL -o webui.zip "$(WEBUI_URL)"
	unzip -qo webui.zip
	rm -rf "$(WEBUI_DIR)"
	mv "$(WEBUI_ASSET:.zip=)" "$(WEBUI_DIR)"
	rm -f webui.zip
	@echo "WebUI $(WEBUI_VERSION) unpacked into ./$(WEBUI_DIR)/"

run: $(TARGET)
	./$(TARGET)

test:
	node test/run-tests.js

clean:
	rm -f $(TARGET) *.o

distclean: clean
	rm -rf "$(WEBUI_DIR)" webui.zip

.PHONY: all check-webui webui run test clean distclean
