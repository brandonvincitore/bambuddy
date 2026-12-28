#!/usr/bin/env python3
"""NAU7802 Scale Diagnostic.

I2C address: 0x2A
Bus: /dev/i2c-1 (GPIO2/GPIO3 on RPi)
"""

import os
import sys

import smbus2

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "daemon")))

from nau7802 import I2C_BUS, NAU7802, NAU7802_ADDR, REG_ADC, REG_CTRL1, REG_CTRL2, REG_PGA, REG_PU_CTRL, REG_REVISION


def main():
    print("=" * 60)
    print("NAU7802 Scale Diagnostic")
    print("=" * 60)

    print(f"Configured bus: {I2C_BUS}, address: 0x{NAU7802_ADDR:02X}")

    # Probe both common I2C buses and show where devices are actually visible.
    found_by_bus: dict[int, list[int]] = {}
    for bus_num in (0, 1):
        found_by_bus[bus_num] = []
        try:
            with smbus2.SMBus(bus_num) as probe_bus:
                for addr in range(0x03, 0x78):
                    try:
                        probe_bus.read_byte(addr)
                        found_by_bus[bus_num].append(addr)
                    except OSError:
                        continue
        except FileNotFoundError:
            continue
        except PermissionError:
            continue

    for bus_num, addrs in found_by_bus.items():
        if addrs:
            pretty = " ".join(f"0x{a:02X}" for a in addrs)
            print(f"Bus {bus_num} devices: {pretty}")
        else:
            print(f"Bus {bus_num} devices: (none)")

    if NAU7802_ADDR not in found_by_bus.get(I2C_BUS, []):
        for alt in (1, 0):
            if alt != I2C_BUS and NAU7802_ADDR in found_by_bus.get(alt, []):
                print(f"\nHint: NAU7802 (0x{NAU7802_ADDR:02X}) appears on bus {alt}, not configured bus {I2C_BUS}.")
                print(f"Try: SPOOLBUDDY_I2C_BUS={alt} .../scale_diag.py")
                break

    scale = NAU7802()
    try:
        print("[1] Initializing...")

        scale.init()

        # Print key interpreted config values
        revision = scale.read_reg(REG_REVISION)
        revision_id = revision & 0x0F
        print(f"    Revision ID: {revision_id}")

        # PU_CTRL bit 7: AVDD source select
        pu_ctrl = scale.read_reg(REG_PU_CTRL)
        avdds = (pu_ctrl >> 7) & 0x1
        avdds_str = "Internal LDO" if avdds == 1 else "AVDD pin input"
        print(f"    AVDD source: {avdds_str}")
        ctrl1 = scale.read_reg(REG_CTRL1)
        vldo = (ctrl1 >> 3) & 0b111
        vldo_map = {
            0b111: "2.4V",
            0b110: "2.7V",
            0b101: "3.0V",
            0b100: "3.3V",
            0b011: "3.6V",
            0b010: "3.9V",
            0b001: "4.2V",
            0b000: "4.5V",
        }
        vldo_str = vldo_map[vldo]
        gain = ctrl1 & 0b111
        gain_str = f"{1 << gain}x"
        print(f"    LDO setting (VLDO): {vldo_str}")
        print(f"    Gain setting: {gain_str}")
        ctrl2 = scale.read_reg(REG_CTRL2)
        sps = (ctrl2 >> 4) & 0b111
        sps_map = {
            0b000: "10 SPS",
            0b001: "20 SPS",
            0b010: "40 SPS",
            0b011: "80 SPS",
            0b100: "320 SPS",
        }
        sps_str = sps_map.get(sps, f"Unknown ({sps})")
        print(f"    Sample rate: {sps_str}")
        adc = scale.read_reg(REG_ADC)
        chopper = (adc >> 4) & 0b11
        chopper_str = "Disabled" if chopper == 0b11 else "Enabled"
        print(f"    ADC chopper: {chopper_str}")
        pga = scale.read_reg(REG_PGA)
        low_esr = (pga >> 6) & 0x1
        low_esr_str = "Enabled" if low_esr == 0 else "Disabled"
        print(f"    PGA low-ESR caps: {low_esr_str}")

        print("[2] Waiting for first reading...")
        print("    Reading 10 samples (10 SPS = ~1 second)...")
        readings = []
        for i in range(10):
            if not scale.wait_data_ready(timeout_s=2.0):
                print(f"    Timeout waiting for data ready (sample {i + 1})")
                sys.exit(1)
            raw = scale.read_raw()
            readings.append(raw)
            print(f"    Sample {i + 1:2d}: {raw:>10d}")

        avg = sum(readings) / len(readings)
        spread = max(readings) - min(readings)
        print(f"\n    Average: {avg:>10.0f}")
        print(f"    Min:     {min(readings):>10d}")
        print(f"    Max:     {max(readings):>10d}")
        print(f"    Spread:  {spread:>10d}")

        print("\n" + "=" * 60)
        print("Diagnostic complete!")
        print("=" * 60)

    except Exception as e:
        print(f"\nERROR: {e}")
        is_known_error = False

        if isinstance(e, OSError):
            if e.errno == 16:  # Device or resource busy
                is_known_error = True
                print("\nI2C DEVICE BUSY (Errno 16): Another process is using the I2C bus.")
                print("This typically means the SpoolBuddy daemon is already reading the scale.")
                print("\nTo run this diagnostic, stop the daemon first:")
                print("  sudo systemctl stop spoolbuddy")
                print("  # Run diagnostic")
                print("  .../scale_diag.py")
                print("  # Restart daemon when done:")
                print("  sudo systemctl start spoolbuddy")
            elif e.errno == 121:
                is_known_error = True
                print("\nI2C NACK (Errno 121): the device did not acknowledge reads at 0x2A.")
                print("Check:")
                print("  - NAU7802 SDA/SCL are on the configured bus pins")
                print("  - 3.3V and GND are correct and stable")
                print("  - Sensor address is really 0x2A")
                print("  - No loose wire or swapped SDA/SCL")
            else:
                print(f"\nI2C Error (Errno {e.errno}): {e}")

        # Only print full traceback for unexpected errors
        if not is_known_error:
            import traceback

            traceback.print_exc()

        sys.exit(1)
    finally:
        scale.close()


if __name__ == "__main__":
    main()
