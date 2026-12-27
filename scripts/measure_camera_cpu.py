"""Sample selected local FFmpeg workers without reading URLs or process arguments.

Linux only. Run for the same duration per scenario, with and without the
experimental JPEG cadence. Supply the source and any active profile PIDs.
Use no PIDs for the zero-viewer baseline if there is no active source.
"""

import argparse
import json
import os
import time
from pathlib import Path


def sample(pid):
    stat = Path(f"/proc/{pid}/stat").read_text()
    name, _, rest = stat.partition(") ")
    if not name.endswith("(ffmpeg"):
        raise ValueError(f"Expected an ffmpeg process at PID {pid}")
    fields = rest.split()  # state is field 3, starttime is field 22
    return fields[19], int(fields[11]) + int(fields[12])


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("scenario", choices=["idle", "high", "shared", "mixed", "fallback"])
    cli.add_argument("pids", nargs="*", type=int)
    cli.add_argument("--seconds", type=int, default=30)
    args = cli.parse_args()
    if args.seconds < 1 or (not args.pids and args.scenario != "idle"):
        cli.error("Supply a positive duration and the active FFmpeg PIDs")
    start = time.monotonic()
    before = {pid: sample(pid) for pid in args.pids}
    time.sleep(args.seconds)
    cpu = 0
    for pid, (birth, ticks) in before.items():
        current_birth, current = sample(pid)
        if current_birth != birth:
            cli.error("Process replaced during sample")
        cpu += current - ticks
    elapsed = time.monotonic() - start
    print(
        json.dumps(
            {
                "scenario": args.scenario,
                "workers": len(before),
                "seconds": elapsed,
                "cpu_seconds": cpu / os.sysconf("SC_CLK_TCK"),
            }
        )
    )


if __name__ == "__main__":
    main()
