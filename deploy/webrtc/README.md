# Workspace camera relay

Focus and Studio share a receive-only video player. Apple browsers supporting H.264 MediaSource start with fragmented MP4 over the authenticated Bambuddy connection. The menu labels this path **H.264**. Other browsers prefer **WebRTC** and can use the same MP4 path when the relay's media port is unreachable. Both use the same camera and quality profiles.

Auto starts at the original camera quality unless the browser reports a constrained connection. Three poor two-second samples trigger a step down. Recovery needs at least a minute of clean playback, with longer waits after subsequent upgrades. The menu shows the received stream and measured playback when the browser supplies statistics. A manual choice is local to this browser, account, and printer.

High copies H.264 from the printer. Balanced and Data saver each share one on-demand, lower bitrate H.264 encoder across viewers. The server still makes JPEGs so monitoring, snapshots, and the original camera clients can use the same printer connection. The wall, standalone camera page and external cameras keep their existing players. A change keeps the current player active until the new player presents a frame. Selecting Auto and High uses one player when the profile is unchanged.

For H2D and O1D relay sources started at 8 fps, FFmpeg uses one thread to encode the shared JPEGs. The requested frame rate, JPEG quality and High H.264 copy stay the same. Other source rates and models keep FFmpeg’s default thread selection.

On initial connection the player can show one JPEG from the shared broadcaster while the video decoder starts. The spinner remains until the first video frame. A fast start skips the extra request. The H2D relay also preserves the first keyframe FFmpeg reads when probing the stream.

Home keeps one playing video for up to 12 seconds during navigation within the same tab. Hiding the tab, changing account or printer, losing access, or closing the camera releases it. Data saver and MJPEG skip this grace period. The browser keeps no saved camera images. The server's separate five-second grace period still lets other viewers join the upstream.

**MJPEG** in the menu means compatibility mode. The menu offers **Retry video** while keeping the current picture. It retains the last quality preference. If a reverse proxy sits in front of the app, allow streaming POST responses without buffering for the camera video endpoint. It requires the same permissions as the WebRTC endpoint and no additional public listener.

## Optional private Docker installation

The included override targets a **bridge-networked** Bambuddy 1.4.0 Compose project with the redesign's static assets mounted in the main service. The upstream example defaults to host networking. Check that the base service uses bridge networking before applying this overlay. Recheck the backend modules and image pin together when upgrading Bambuddy.

1. In the Compose project set `BAMBUDDY_BIND_ADDRESS` to the host's private IPv4 address reachable by viewers. Use the same private IP for the main app. The relay advertises that address for ICE. WebRTC needs access to port 8189 there over UDP or TCP. Fragmented MP4 only needs access to Bambuddy. The control API, RTSP and HTTP signaling listeners stay on loopback in the app's network namespace. No public STUN or TURN service is configured.
2. Stage `backend/app/api/routes/camera.py`, `backend/app/services/camera_webrtc.py` and this directory's `mediamtx.yml` in `personal/webrtc/` beside the Compose file. Use readable files and preserve the names. Install the [MediaMTX v1.22.1 release](https://github.com/bluenviron/mediamtx/releases/tag/v1.22.1) binary in that directory as `mediamtx`, mode 0755, with its license. Verify the archive against the release digest. The tested Linux amd64 tarball has SHA-256 `654fefeaefacec7af6b439ab918cddef24189111a50a6df23ee29aa0c0c31d13`.
3. Back up the installation and database. Once printers and queues are idle, enable `compose.override.yaml`, check `docker compose config --quiet`, then use `docker compose up -d --wait`. The relay uses the same image for its FFmpeg binary, with a read-only filesystem and no data or logs volumes from the app.
4. Check both services with `docker compose ps`. Open a workspace camera, then its quality control. Check for H.264 or WebRTC, change profiles and verify playback in fullscreen. For a local relay check, run `docker compose exec -T bambuddy curl -fsS http://127.0.0.1:19997/v3/paths/list`. A path appears only when the camera has viewers.

## Recovery

Closing a viewer releases its peer or MP4 process. Other viewers retain their own subscriptions. When access changes, Bambuddy rechecks the original viewer independently of the relay. If the relay fails, the original MJPEG path stays available. After restoring the relay, close all views for at least six seconds to retire the previous shared camera process and reopen the workspace.

To remove the override when idle, stop and remove only the `camera-relay` service before removing the override, then use `docker compose up -d --wait` to recreate the main service with the base configuration. The camera feature has no database migration.
