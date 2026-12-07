#!/usr/bin/env python3
"""Prepare the pinned SDK for the headless relay and its status LED."""
import argparse
from pathlib import Path
import subprocess

SDK_COMMIT = "a5f809f621c4cbdbd37336fe17e7cdb74cebf3fe"
SDK_URL = "https://github.com/facebookincubator/muse-gadget-sdk.git"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    checkout = args.directory.resolve()
    if not (checkout / ".git").exists():
        checkout.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "clone", "--no-checkout", SDK_URL, str(checkout)], check=True)
        subprocess.run(["git", "-C", str(checkout), "checkout", "--detach", SDK_COMMIT], check=True)
    revision = subprocess.check_output(["git", "-C", str(checkout), "rev-parse", "HEAD"], text=True).strip()
    if revision != SDK_COMMIT:
        raise SystemExit(f"SDK revision differs; expected {SDK_COMMIT}. Use a separate checkout.")
    source = checkout / "esp32/main/sdk_token_console.c"
    data = source.read_text()
    # Provision only over the wired reader. Leave the SDK's shared command
    # handler and physical-presence check intact. Both task stacks are now
    # 4096 bytes upstream. The relay still needs room for a 1 KiB token
    # plus its command prefix and a full command arriving in one USB burst.
    for old, new in (
        ("#define COMMAND_LINE_MAX 1024", "#define COMMAND_LINE_MAX 1280"),
        ("cfg.rx_buffer_size = COMMAND_LINE_MAX;", "cfg.rx_buffer_size = 2048;"),
        ("static void feed(line_reader_t *r, char c) {",
         "/* Muse Relay serial hook; see firmware/tools/prepare_sdk.py. */\n"
         "extern bool muse_relay_console_command(const char *line);\n"
         "static void feed(line_reader_t *r, char c) {"),
        ("    if (!r->overflow && r->buf[0] == '>' && !muse_local_press_console(r->buf + 1)) sdk_token_console_command(r->buf + 1);",
         "    if (!r->overflow && r->buf[0] == '>') {\n"
         "        const char *line = r->buf + 1;\n"
         "        if (!muse_local_press_console(line) && !muse_relay_console_command(line))\n"
         "            sdk_token_console_command(line);\n"
         "    }"),
    ):
        if data.count(new) == 1:
            continue
        if data.count(old) != 1:
            raise SystemExit("SDK serial console changed; refusing to guess patch placement")
        data = data.replace(old, new)
    if data != source.read_text():
        source.write_text(data)
    noise = checkout / "esp32/main/noise_control.cpp"
    data = noise.read_text()
    # Reuse the SDK's compact outbound sizes, while the headless/no-board
    # profile gets its ordinary 17 KiB inbound size. Keep the full UI disabled.
    for anchor in (
        "#if (CONFIG_MUSE_ENABLED && !CONFIG_SPIRAM && !CONFIG_HOMEHUB_TUNNEL) || \\\n"
        "    CONFIG_HOMEHUB_LED_BACKEND_CYD_ILI9341",
        "#if SMALL_CONTROL_SESSION && (CONFIG_MUSE_BOARD_M5STACK_CARDPUTER_ADV || \\\n"
        "                              CONFIG_MUSE_BOARD_AI_PASSPORT || \\\n"
        "                              CONFIG_MUSE_BOARD_M5STACK_ATOMS3)",
    ):
        patched = ("/* Muse Relay headless buffers; see firmware/tools/prepare_sdk.py. */\n"
                   "#if CONFIG_MUSE_RELAY_COMPACT_NOISE || \\\n    " + anchor.removeprefix("#if "))
        if data.count(patched) == 1:
            continue
        if data.count(anchor) != 1:
            raise SystemExit("SDK Noise buffer conditions changed; refusing to guess patch placement")
        data = data.replace(anchor, patched)
    noise.write_text(data)
    # Apply the SDK's existing four-MSS/no-PSRAM window exception to this
    # headless profile too. Keep its exact size and no-tunnel checks intact.
    validation = checkout / "esp32/cmake/validate_config.cmake"
    data = validation.read_text()
    anchor = "NOT ((CONFIG_MUSE_BOARD_M5STACK_CARDPUTER_ADV OR CONFIG_MUSE_BOARD_AI_PASSPORT) AND NOT CONFIG_SPIRAM AND"
    patched = "NOT ((CONFIG_MUSE_BOARD_M5STACK_CARDPUTER_ADV OR CONFIG_MUSE_BOARD_AI_PASSPORT OR CONFIG_MUSE_RELAY_COMPACT_NOISE) AND NOT CONFIG_SPIRAM AND"
    marker = "# Muse Relay adds its compact headless profile to the four-MSS window exception.\n"
    if patched not in data:
        if data.count(anchor) != 1:
            raise SystemExit("SDK TCP profile check changed; refusing to guess patch placement")
        data = data.replace(anchor, patched)
        data = data.replace("# Shared build-profile checks.", marker + "# Shared build-profile checks.", 1)
    elif data.count(patched) != 1 or data.count(marker) != 1:
        raise SystemExit("SDK TCP profile patch differs; refusing to guess patch placement")
    validation.write_text(data)
    # Expose the SDK's existing public reachability check to the relay task.
    # The LED does not launch a second network task or open another TLS session.
    probe = checkout / "esp32/main/link_probe.c"
    data = probe.read_text()
    anchor = "static void probe_task(void *arg) {\n"
    helper = (
        "bool link_probe_internet_reachable(void) {\n"
        "    return reached(connect_public(PUBLIC_HOSTS[0]))\n"
        "        || reached(connect_public(PUBLIC_HOSTS[1]));\n"
        "}\n\n"
    )
    if helper not in data:
        if data.count(anchor) != 1:
            raise SystemExit("SDK connectivity probe changed; refusing to guess patch placement")
        probe.write_text(data.replace(anchor, helper + anchor))
    probe_header = checkout / "esp32/main/link_probe.h"
    data = probe_header.read_text()
    declaration = "bool link_probe_internet_reachable(void);\n"
    anchor = "void link_probe_on_stall(void);\n"
    if declaration not in data:
        if data.count(anchor) != 1 or data.count("#pragma once\n") != 1:
            raise SystemExit("SDK connectivity header changed; refusing to guess patch placement")
        data = data.replace("#pragma once\n", "#pragma once\n\n#include <stdbool.h>\n")
        probe_header.write_text(data.replace(anchor, anchor + "\n" + declaration))
    # A relay update is healthy once both Muse and the authenticated relay respond.
    app = checkout / "esp32/main/app.c"
    data = app.read_text()
    gate = "if (noise_ctrl_is_connected() && muse_relay_ota_healthy())"
    start = data.index("static void ota_verify_task(void *arg) {")
    first = data.index("if (noise_ctrl_is_connected()", start)
    if not data.startswith(gate, first):
        if not data.startswith("if (noise_ctrl_is_connected())", first):
            raise SystemExit("SDK OTA health check changed")
        data = data[:first] + data[first:].replace("if (noise_ctrl_is_connected())", gate, 1)
        app.write_text(data[:start] + "extern bool muse_relay_ota_healthy(void);\n" + data[start:])
    print(f"Pinned Muse SDK prepared: {SDK_COMMIT}")


if __name__ == "__main__":
    main()
