# How I use Bambuddy with my H2D

When I check a print from my phone, I want to see how the part looks and how much time is left. I put the camera right above the progress bar. On a bigger screen, they sit side by side.

This is my personal fork of [Bambuddy v1.4.0](https://github.com/maziggy/bambuddy/tree/v1.4.0). Thanks to [maziggy and the Bambuddy contributors](https://github.com/maziggy/bambuddy) for building and maintaining it.

[What changed](#what-changed) · [24-second walkthrough (MP4)](docs/showcase/workspace.mp4?raw=true) · [Compare with v1.4.0](https://github.com/brandonvincitore/bambuddy/compare/a3b38bce639bc0033e1ba58c105809531428d97c...main) · [Official releases](https://github.com/maziggy/bambuddy/releases)

![Desktop view of a planter at 70%, with the camera, active spool, temperatures and fan speeds visible together](docs/showcase/desktop.png)

*The app is running with a simulated camera feed and example printer data. The video speeds up the model rotation.*

## What changed

### Monitoring a printer

- **Home** puts the camera, job progress and controls together. Choose Focus or Studio, then move or hide panels separately for phone and desktop.
- **Fleet view** stays available under **Customize**. Without a saved preference, users who can see one to three printers start on Home. Those who can see more start in fleet view.
- **Navigation and appearance** include a phone tab bar, page search, larger touch targets and better keyboard navigation in dialogs. Graphite is the default dark background.
- **Live video** supports fullscreen, pan, zoom and automatic reconnection. The optional [video relay](deploy/webrtc/README.md) adds adaptive WebRTC and H.264 playback with MJPEG fallback.
- **Temperatures and cooling** share a desktop card with heater history, fan controls and an optional [H2D diagram](docs/h2d-diagram.md).
- **Filament** distinguishes loaded spools from the one feeding the print. Manage AMS units, check humidity trends and spot low stock from Home.

### From file to finished print

- **Library** groups files, archives, projects and model sources. An optional [watched folder](scripts/watch_library_inbox.md) imports 3MF files without queuing them.
- **3D previews** let you rotate and zoom the finished model from Current print or Library. Bambuddy [caches each plate on demand](backend/app/services/model_preview.py) and falls back to available images.
- **Print setup** opens after a single printable upload, refreshes filament mappings and keeps your choices when you dismiss a warning.
- **Queue and history** show why jobs are waiting and which prints need review.
- **Maintenance** puts due tasks first. **Insights** summarizes print outcomes, time and material use across runs.
- **[Workshop](docs/workshop.md)** connects MakerWorld links and design requests to a T3 Code agent through an optional worker. Answer questions, track revisions and record feedback on each print attempt.
- **[Review & Print](docs/prepared-prints.md)** ties a job to one file revision, plate and printer. You decide when to queue it or request changes.

### Reliability and development

- **Browser sessions** use HttpOnly cookies so sign-in can persist across tabs and restarts. Native clients keep bearer tokens.
- **Data protection** includes validating backups before restore, preserving foreign keys and keeping existing archive attachments if replacement fails.
- **Printer reliability** fixes cover virtual printer edits, scheduler retries, MQTT sequence collisions and repeat jobs inheriting stale settings or creator details.
- **Background work** stops polling Obico when detection is disabled and loads full Workshop details on demand. Supported 8 fps camera relays use one JPEG encoder thread.
- **Shared code** replaces duplicate 3MF parsing, authentication, scheduling and UI logic. Tests share fixtures and exercise the application directly.
- **Builds and CI** can [queue heavy checks and limit workers](docs/compute-checks.md), reuse [verified frontend builds](docs/frontend-snapshots.md) and copy SQLite test schemas. Docker startup checks replace a duplicate integration run.

The [cleanup in PR #13](https://github.com/brandonvincitore/bambuddy/pull/13) removed 71,071 lines net across Bambuddy and SpoolBuddy, mostly from tests and translations. The audit found the same 717 HTTP paths and 468 MCP tools before and after the cleanup.

<p align="center">
  <img src="docs/showcase/phone.png" width="40%" alt="Phone view showing the camera, time remaining, cooling and temperature history">
  &nbsp;&nbsp;
  <img src="docs/showcase/model.png" width="40%" alt="The same fluted planter rotated to show the inside in the 3D viewer">
</p>

## Trying the fork

I use one H2D. Other printers and mixed fleets still need testing. Follow the [development setup](CONTRIBUTING.md#development-setup) and rebuild the frontend to replace the bundled upstream UI.

```sh
cd frontend
npm ci
npm run build
```

To update, save local edits (including rebuilt files in `static/`), pull from this fork and rebuild the frontend. The in-app updater only fast-forwards clean checkouts of the official repository.

[AGPL-3.0](LICENSE)
