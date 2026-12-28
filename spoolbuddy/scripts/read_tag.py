#!/usr/bin/env python3
"""Read a Classic or NTAG tag using the installed PN5180 driver."""

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "daemon"))

from pn5180 import BAMBU_BLOCKS, PN5180 as PN5180Driver, SPI_BUS, SPI_DEVICE, get_sector_key, hkdf_derive_keys


class PN5180(PN5180Driver):
    def _log_activation_issue(self, message: str, *args) -> None:
        print("    " + message % args)

    def _ntag_reactivate(self, expected_uid: bytes) -> bool:
        """Full hardware reset + RF activation for NTAG re-selection between reads.

        The PN5180 enters an unrecoverable state after an NTAG READ command —
        simple RF off/on cycles cannot re-select the tag. A full GPIO hardware
        reset is required to clear the internal transceiver state.
        """
        self.reset()
        self.load_rf_config(0x00, 0x80)  # ISO 14443A
        time.sleep(0.010)
        self.rf_on()
        time.sleep(0.030)
        self.set_transceive_mode()

        result = self.activate_type_a()
        return result is not None and result[0] == expected_uid

    def _read_ntag_pages(self, start_page: int, num_pages: int, uid: bytes) -> bytes | None:
        """Read NTAG pages (4 bytes each). No authentication required.

        Uses NTAG READ command (0x30) which returns 4 pages (16 bytes) at a time.
        The PN5180 cannot issue consecutive NTAG READs in one session — the card
        stops responding after the first READ. We do a full RF cycle and re-select
        with extended timing between each 4-page batch.
        """
        result = bytearray()
        pages_read = 0
        while pages_read < num_pages:
            if pages_read > 0:
                if not self._ntag_reactivate(uid):
                    print(f"    Failed to reactivate card before page {start_page + pages_read}")
                    return None

            self._prepare_ntag_transceive()

            # READ command: 0x30 + page → returns 16 bytes (4 pages)
            self.send_data([0x30, start_page + pages_read])
            time.sleep(0.010)

            rx_status = self.read_reg(0x13)
            rx_len = rx_status & 0x1FF
            if rx_len < 16:
                # Tag may have fewer pages than requested (e.g. MIFARE Ultralight
                # has only 16 pages). Return what we have so far.
                if result:
                    return bytes(result)
                print(f"    NTAG read page {start_page + pages_read}: rx_len={rx_len} (expected >=16)")
                return None

            data = self.read_data(16)
            pages_to_copy = min(4, num_pages - pages_read)
            result.extend(data[: pages_to_copy * 4])
            pages_read += 4

        return bytes(result)

    def read_bambu_tag(self, uid: bytes) -> dict[int, bytes] | None:
        """Read Bambu tag data blocks using HKDF-derived keys.

        Args:
            uid: 4-byte tag UID (from activate_type_a)
        Returns:
            Dict mapping block number -> 16 bytes of data, or None on failure
        """
        # Derive per-sector keys from UID
        keys = hkdf_derive_keys(uid)

        result = self._reselect_card()
        if result is None:
            print("    Failed to reactivate card")
            return None

        uid_check, _ = result
        if uid_check != uid:
            print(f"    UID mismatch after reactivation: {uid_check.hex()} != {uid.hex()}")
            return None

        # Read blocks with per-sector authentication
        blocks = {}
        current_sector = -1

        for block in BAMBU_BLOCKS:
            sector = block // 4

            # Authenticate when entering a new sector
            if sector != current_sector:
                key = get_sector_key(keys, block)
                if not self.mfc_authenticate(block, key, uid):
                    print(f"    Auth failed for block {block} (sector {sector})")
                    return None
                current_sector = sector

            # Read the block
            data = self.mfc_read_block(block, allow_rx_flags=True)
            if data is None:
                print(f"    Read failed for block {block}")
                return None
            blocks[block] = data

        return blocks

    def read_ntag(self, uid: bytes) -> bytes | None:
        """Read NTAG pages 4-20 (NDEF data area, 68 bytes). No auth needed.

        Used for SpoolEase / OpenPrintTag community tags.
        """
        # Reactivate card
        result = self.reactivate_card()
        if result is None:
            print("    Failed to reactivate card")
            return None

        if result[0] != uid:
            print(f"    UID mismatch after reactivation: {result[0].hex()} != {uid.hex()}")
            return None

        return self._read_ntag_pages(start_page=4, num_pages=17, uid=uid)


def _print_hex_dump(data: bytes, label: str, bytes_per_line: int = 16):
    """Print a hex dump with ASCII sidebar."""
    for i in range(0, len(data), bytes_per_line):
        chunk = data[i : i + bytes_per_line]
        hex_str = " ".join(f"{b:02X}" for b in chunk)
        ascii_str = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
        print(f"    {label}{i:3d}: {hex_str:<{bytes_per_line * 3}}|{ascii_str}|")


def main():
    print("=" * 60)
    print("PN5180 NFC Tag Reader")
    print("  Supports: Bambu (MIFARE Classic) + NTAG (SpoolEase/OpenPrintTag)")
    print("=" * 60)

    try:
        nfc = PN5180()
    except (OSError, RuntimeError) as e:
        print(f"\nERROR: Failed to initialize NFC reader: {e}")

        # Check if it's a resource conflict
        error_str = str(e).lower()
        is_resource_conflict = any(x in error_str for x in ["busy", "resource", "already in use", "permission denied"])

        if is_resource_conflict:
            print("\nGPIO/SPI RESOURCE IN USE: Another process is using the NFC reader.")
            print("This typically means the SpoolBuddy daemon is already reading tags.")
            print("\nTo run this diagnostic, stop the daemon first:")
            print("  sudo systemctl stop spoolbuddy")
            print("  # Run diagnostic")
            print("  .../read_tag.py")
            print("  # Restart daemon when done:")
            print("  sudo systemctl start spoolbuddy")
        else:
            print("\nCheck:")
            print("  - Correct GPIO chip is available (/dev/gpiochip0 or /dev/gpiochip4)")
            print(f"  - SPI device is available (SPI_BUS={SPI_BUS}, SPI_DEVICE={SPI_DEVICE})")
            print("  - GPIO and SPI permissions are correct")
            # Only print full traceback for unexpected errors
            import traceback

            traceback.print_exc()

        sys.exit(1)

    try:
        nfc.reset()
        ver = nfc.read_eeprom(0x10, 2)
        print(f"[1] Reset OK — product v{ver[1]}.{ver[0]}")

        nfc.load_rf_config(0x00, 0x80)  # ISO 14443A
        time.sleep(0.010)
        nfc.rf_on()
        time.sleep(0.030)
        nfc.set_transceive_mode()

        rf = nfc.read_reg(0x1D)
        print(f"[2] RF ON  (RF_STATUS=0x{rf:08X}, TX_RF={'ON' if rf & 1 else 'OFF'})")

        print("[3] Scanning for tag...")
        result = nfc.activate_type_a()

        if result is None:
            print("    No tag found.")
            sys.exit(1)

        uid, sak = result
        tag_types = {
            0x00: "NTAG",
            0x08: "MIFARE Classic 1K",
            0x18: "MIFARE Classic 4K",
        }
        print(f"    UID : {uid.hex().upper()}")
        print(f"    SAK : 0x{sak:02X} ({tag_types.get(sak, 'Unknown')})")

        if sak in (0x08, 0x18):
            # MIFARE Classic 1K or 4K — Bambu Lab tag
            print("[4] Reading Bambu tag data (MIFARE Classic)...")
            blocks = nfc.read_bambu_tag(uid)

            if blocks is None:
                print("    Failed to read tag data.")
                sys.exit(1)

            print("[5] Tag data:")
            for block_num in BAMBU_BLOCKS:
                data = blocks[block_num]
                hex_str = " ".join(f"{b:02X}" for b in data)
                ascii_str = "".join(chr(b) if 32 <= b < 127 else "." for b in data)
                print(f"    Block {block_num:2d}: {hex_str}  |{ascii_str}|")

            raw = b""
            for block_num in BAMBU_BLOCKS:
                raw += blocks[block_num]
            print(f"\n    Raw payload ({len(raw)} bytes): {raw.hex().upper()}")
            print(f"    tray_uuid (block 9): {blocks[9][:16].hex().upper()}")

        elif sak == 0x00:
            # NTAG / MIFARE Ultralight family — SpoolEase / OpenPrintTag
            print("[4] Reading NTAG data (pages 4-20)...")
            ntag_data = nfc.read_ntag(uid)

            if ntag_data is None:
                print("    Failed to read NTAG data.")
                sys.exit(1)

            print(f"[5] NTAG data ({len(ntag_data)} bytes):")
            _print_hex_dump(ntag_data, "page ")

        else:
            print(f"    Unsupported tag type (SAK=0x{sak:02X})")
            sys.exit(1)

    except Exception as e:
        print(f"\nERROR: {e}")
        import traceback

        traceback.print_exc()
        sys.exit(1)
    finally:
        try:
            nfc.rf_off()
        except Exception as e:
            print(f"\nERROR: Failed to turn off NFC field: {e}", file=sys.stderr)
            sys.exit(1)
        finally:
            nfc.close()

    print("\n" + "=" * 60)
    print("Tag read complete!")
    print("=" * 60)


if __name__ == "__main__":
    main()
