# How I use Bambuddy with my H2D

When I check a print from my phone, I want to see how the part looks and how much time is left. I put the camera right above the progress bar. On a bigger screen, they sit side by side.

This is a personal fork of [Bambuddy](https://github.com/maziggy/bambuddy). Thanks to maziggy and everyone who builds and maintains it.

[Watch the 24-second walkthrough (MP4)](docs/showcase/workspace.mp4?raw=true) · [Official Bambuddy releases](https://github.com/maziggy/bambuddy/releases)

![Desktop view of a planter at 70%, with the camera, active spool, temperatures and fan speeds visible together](docs/showcase/desktop.png)

*The app is running with a simulated camera feed and example printer data. The video speeds up the model rotation.*

## What changed

- Move or hide panels and save separate layouts for phone and desktop.
- See the active spool next to a combined temperature and fan card on desktop.
- Open the camera in fullscreen. An optional [video relay](deploy/webrtc/README.md) adds adaptive quality.
- Open a print or Library thumbnail to rotate and zoom the finished model when geometry is available.
- Review a [prepared print](docs/prepared-prints.md) before deciding whether to queue it.

<p align="center">
  <img src="docs/showcase/phone.png" width="40%" alt="Phone view showing the camera, time remaining, cooling and temperature history">
  &nbsp;&nbsp;
  <img src="docs/showcase/model.png" width="40%" alt="The same fluted planter rotated to show the inside in the 3D viewer">
</p>

## Trying the branch

I designed this around one H2D. Other printers and mixed fleets still need testing. This branch is based on [Bambuddy v1.4.0](https://github.com/maziggy/bambuddy/blob/v1.4.0/README.md). Follow the [development setup](CONTRIBUTING.md#development-setup) and rebuild the frontend to replace the bundled upstream UI.

```sh
cd frontend
npm ci
npm run build
```

To update this fork, pull changes from your fork and rebuild the frontend. The in-app updater only fast-forwards a clean checkout of the official repository. If it reports local changes, check `git status` and save any edits, including rebuilt files in `static/`, before retrying with **Check Now**.

[The workshop integration](docs/workshop.md) and [H2D artwork](docs/h2d-diagram.md) require separate setup.

[AGPL-3.0](LICENSE)
