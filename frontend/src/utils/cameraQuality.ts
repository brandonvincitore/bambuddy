export type CameraQuality = 'auto' | 'high' | 'balanced' | 'saver';
export type CameraProfile = Exclude<CameraQuality, 'auto'>;
export interface CameraStreamStats {
  transport: 'webrtc' | 'mp4' | 'mjpeg';
  switching?: boolean;
  switchFailed?: boolean;
  profile?: CameraProfile;
  width?: number;
  height?: number;
  fps?: number;
  /** Received video payload in bits per second. */
  bitrate?: number;
}

function preferredProfile(): CameraProfile {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  if (connection?.saveData || connection?.effectiveType?.endsWith('2g')) return 'saver';
  return connection?.effectiveType === '3g' ? 'balanced' : 'high';
}

// Read rates from adjacent receiver reports. The source can run at a very
// different FPS from the display, and a low source FPS needn't mean congestion.
export function sampleCamera(current: RTCInboundRtpStreamStats, previous?: RTCInboundRtpStreamStats) {
  if (!previous || current.id !== previous.id || current.timestamp <= previous.timestamp) return;
  const seconds = (current.timestamp - previous.timestamp) / 1000;
  const delta = (a?: number, b?: number) => a == null || b == null ? undefined : Math.max(0, a - b);
  const bytes = delta(current.bytesReceived, previous.bytesReceived);
  const frames = delta(current.framesDecoded, previous.framesDecoded);
  const dropped = delta(current.framesDropped, previous.framesDropped) ?? 0;
  const lost = delta(current.packetsLost, previous.packetsLost) ?? 0;
  const received = delta(current.packetsReceived, previous.packetsReceived) ?? 0;
  const freezes = delta(current.freezeCount, previous.freezeCount) ?? 0;
  const loss = lost / Math.max(1, received + lost);
  const drops = dropped / Math.max(1, (frames ?? 0) + dropped);
  return {
    bitrate: bytes == null ? undefined : Math.round(8 * bytes / seconds),
    fps: frames == null ? current.framesPerSecond : Math.round(frames / seconds),
    poor: loss >= .05 || drops >= .15 || freezes > 0,
    clear: loss < .01 && drops < .03 && !freezes && received > 0 && (frames ?? current.framesPerSecond ?? 0) > 0,
  };
}

// A new profile needs a new stream. Wait for three bad two-second intervals
// before stepping down. Try one step up after a full minute of clean video,
// then back off further if that link cannot sustain the sharper picture.
export function cameraProfiles(quality: CameraQuality) {
  let profile = quality === 'auto' ? preferredProfile() : quality;
  let poor = 0, clear = 0, recovery = 30;
  return {
    get current() { return profile; },
    select(next: CameraQuality) {
      quality = next;
      profile = next === 'auto' ? preferredProfile() : next;
      poor = clear = 0;
      recovery = 30;
    },
    restore(active: CameraProfile) {
      if (quality === 'auto') {
        profile = active;
        poor = clear = 0;
      }
    },
    adapt(sample: ReturnType<typeof sampleCamera>) {
      if (quality !== 'auto' || !sample) return false;
      poor = sample.poor ? poor + 1 : 0;
      clear = sample.clear ? clear + 1 : 0;
      if (poor >= 3 && profile !== 'saver') {
        profile = profile === 'high' ? 'balanced' : 'saver';
      } else if (clear >= recovery && profile !== 'high') {
        const ceiling = preferredProfile();
        if (ceiling === 'saver' || ceiling === profile) return false;
        profile = profile === 'saver' ? 'balanced' : 'high';
        recovery = Math.min(150, recovery * 2);
      } else return false;
      poor = clear = 0;
      return true;
    },
  };
}
