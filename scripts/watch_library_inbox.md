# Watched print inbox

Save a sliced `.gcode.3mf` or a project `.3mf` in `~/Bambuddy/Inbox`. A copy appears in **Files → All Files** after two matching scans, normally within 5–10 seconds plus import time. Open the file to review the print settings. Projects without G-code still need slicing. The watcher never queues or starts a print.

The host needs Linux, Python 3.10+ and access to the running `bambuddy` Docker Compose service. Use a private folder for trusted files. Replace the example Compose directory and owner ID with your own. The owner must be an active Bambuddy account with `library:upload`. Existing library visibility rules apply.

## Run one scan

From the repository root, run the following with the service running.

```sh
mkdir -p -m 700 "$HOME/Bambuddy/Inbox"
python3 scripts/watch_library_inbox.py \
  --inbox "$HOME/Bambuddy/Inbox" \
  --compose-dir "$HOME/Services/bambuddy" \
  --owner-id 1 \
  --state-dir "$HOME/.local/state/bambuddy-inbox" \
  --once
```

`--once` imports all stable candidates and exits. Omit it for continuous watching. The watcher ignores subdirectories, symlinks, hidden files and raw `.gcode`. For long copies, write to a `.part` file first, then rename it. Incomplete archives wait for a change. Failed transfers retry after a minute in continuous mode.

Originals stay in the inbox. Removing one leaves its library copy intact. A receipt in the private state directory prevents an unchanged file from returning after deletion in Bambuddy or a watcher restart. Save a new revision under the same name for a separate library entry, or rename a file to intentionally import another copy.

## Show the folder in Library

For a personal frontend build, set both environment variables below before building. Use the same owner ID as the watcher and a display path safe to include in a public JavaScript bundle. The path is a label only. Start the service separately.

```sh
export VITE_BAMBUDDY_INBOX='~/Bambuddy/Inbox'
export VITE_BAMBUDDY_INBOX_OWNER=1
```

The configured user can find the folder under **Library → … → Auto-detect folder**. All Files refreshes every ten seconds while visible. New arrivals never interrupt an open dialog. Choose **Print** on the file when ready. Unsliced projects still need slicing.

## Optional login service

Copy the script to `~/.local/bin/watch_library_inbox.py`. Put the following in `~/.config/systemd/user/bambuddy-inbox.service`, using the same arguments as above.

```ini
[Unit]
Description=Import 3MFs into Bambuddy

[Service]
ExecStart=/usr/bin/python3 %h/.local/bin/watch_library_inbox.py --inbox %h/Bambuddy/Inbox --compose-dir %h/Services/bambuddy --owner-id 1 --state-dir %h/.local/state/bambuddy-inbox
UMask=0077
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now bambuddy-inbox.service
journalctl --user -u bambuddy-inbox.service -f
```

Stop watching with `systemctl --user disable --now bambuddy-inbox.service`. Stop the service before running a manual scan with the same state directory.
