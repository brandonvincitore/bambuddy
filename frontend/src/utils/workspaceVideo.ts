import { ApiError } from '../api/client';
import { cameraProfiles, type CameraProfile, type CameraQuality, type CameraStreamStats } from './cameraQuality';
import { openMp4Camera, supportsMp4Camera } from './mp4Camera';
import { openWebRtcCamera } from './webrtcCamera';

type Transport = 'webrtc' | 'mp4';

interface Player {
  video: HTMLVideoElement;
  controller: AbortController;
  transport: Transport;
  profile: CameraProfile;
  timer?: number;
}

interface Options {
  printerId: number;
  retrying?: boolean;
  players: [HTMLVideoElement, HTMLVideoElement];
  quality: CameraQuality;
  getToken: () => Promise<string | undefined>;
  preview: (token?: string) => void;
  latestToken: () => string | undefined;
  expired: () => void;
  forbidden: () => void;
  playing: (stats: CameraStreamStats) => void;
  interrupted: () => void;
  compatibility: () => void;
}

// The camera source stays open across handoffs. One visible player, plus at
// most one incoming player until a decoded frame is ready for presentation.
export function workspaceVideo(options: Options) {
  const { players, printerId } = options;
  const profiles = cameraProfiles(options.quality);
  const apple = navigator.vendor === 'Apple Computer, Inc.' || /iPhone|iPad|iPod/.test(navigator.userAgent);
  const mp4 = supportsMp4Camera();
  const rtc = typeof RTCPeerConnection === 'function';
  // Safari can reach Bambuddy over the VPN while lacking a usable WebRTC
  // candidate. Use the authenticated same-origin H.264 route from the start.
  const first = mp4 && (apple || !rtc) ? 'mp4' : rtc ? 'webrtc' : null;
  // A manual retry can also try RTC after an incompatible Apple decoder.
  let tryRtc = options.retrying && first === 'mp4' && rtc;
  let current: Player | undefined;
  let pending: Player | undefined;
  let stats: CameraStreamStats | undefined;
  let initial = true;
  let failed = false;
  let stopped = false;

  function close(player?: Player) {
    if (!player) return;
    window.clearTimeout(player.timer);
    delete player.video.dataset.playing;
    player.controller.abort();
  }

  function publish() {
    if (stats) options.playing({
      ...stats,
      ...(pending && { switching: true }),
      ...(failed && { switchFailed: true }),
    });
  }

  function lost(player: Player) {
    if (stopped || player.controller.signal.aborted) return;
    close(player);
    if (pending === player) pending = undefined;
    if (current === player) {
      current = undefined;
      stats = undefined;
      options.interrupted();
    }
    if (pending) return;
    if (tryRtc && !current) {
      tryRtc = false;
      return start('webrtc');
    }
    if (player.transport === 'webrtc' && mp4 && first !== 'mp4') return start('mp4');
    if (current) {
      profiles.restore(current.profile);
      failed = true;
      publish();
    } else {
      options.compatibility();
    }
  }

  async function prepare(player: Player) {
    const { signal } = player.controller;
    try {
      const token = await options.getToken();
      if (signal.aborted) return;
      if (initial && player.profile !== 'saver' && !options.retrying) options.preview(token);
      initial = false;
      const open = player.transport === 'mp4' ? openMp4Camera : openWebRtcCamera;
      await open({
        printerId, video: player.video, signal,
        profiles: {
          current: player.profile,
          adapt: sample => player === current && !pending && profiles.adapt(sample),
        },
        token: () => options.latestToken() ?? token,
        reconnect: reason => {
          if (signal.aborted) return;
          if (reason === 'fallback') return lost(player);
          if (player === current && !pending) start(player.transport);
        },
        onPlaying: sample => {
          if (signal.aborted) return;
          if (player === pending) {
            window.clearTimeout(player.timer);
            const old = current;
            tryRtc = false;
            current = player;
            pending = undefined;
            failed = false;
            player.video.dataset.playing = '';
            close(old);
          }
          if (current !== player) return;
          stats = sample;
          publish();
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 403) return options.forbidden();
      if (error instanceof ApiError && error.status === 401) options.expired();
      lost(player);
    }
  }

  function start(transport: Transport | null) {
    if (stopped) return;
    if (!transport) return options.compatibility();
    if (pending?.profile === profiles.current) return;
    close(pending);
    pending = undefined;
    failed = false;
    // Auto and High often refer to exactly the same source.
    if (current?.profile === profiles.current) return publish();
    const player: Player = {
      controller: new AbortController(),
      video: current?.video === players[0] ? players[1] : players[0],
      profile: profiles.current,
      transport,
    };
    pending = player;
    publish();
    player.timer = window.setTimeout(() => lost(player), transport === 'webrtc' ? 4500 : current ? 6500 : 11_000);
    void prepare(player);
  }

  return {
    start: () => start(first),
    select(quality: CameraQuality) {
      profiles.select(quality);
      start(current?.transport ?? pending?.transport ?? first);
    },
    stop() {
      stopped = true;
      close(pending);
      close(current);
    },
  };
}
