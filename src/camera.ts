export type CameraFacing = 'environment' | 'user';

export interface CameraOption {
  deviceId: string;
  label: string;
}

export interface StartOptions {
  facing?: CameraFacing;
  deviceId?: string | null;
  /** Throw instead of falling back to the default camera (used when cycling devices). */
  strict?: boolean;
}

export interface SwitchResult {
  changed: boolean;
  label: string;
  count: number;
}

export class CameraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CameraError';
  }
}

/** Returns a clear explanation when the page is not in a camera-enabled secure context. */
export function cameraSecurityMessage(): string | null {
  if (window.isSecureContext && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') return null;
  const host = location.hostname;
  if (location.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    return `Camera access is blocked on plain HTTP (${location.host}). Run "npm run share" for a publicly trusted https:// URL, or open this app on http://localhost:5173/.`;
  }
  return 'Camera access requires a secure HTTPS (or localhost) connection. Make sure camera permission is enabled in your browser settings.';
}

function explainCameraError(err: unknown): string {
  if (err instanceof CameraError) return err.message;
  const name = err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera permission was blocked. Click the camera icon in your browser’s address bar, set Camera to Allow, then press Enable Camera again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device. Connect a webcam and try again.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The camera is already in use by another app or tab. Close it and try again.';
    case 'OverconstrainedError':
      return 'This camera does not support the requested settings.';
    case 'SecurityError':
      return cameraSecurityMessage() ?? 'Camera access requires HTTPS (or localhost).';
    default:
      return 'Could not start the camera. Please try again or use a different browser.';
  }
}

export class CameraController {
  readonly video: HTMLVideoElement;
  facing: CameraFacing = 'environment';
  /** True when the displayed video is mirrored (front / user camera). */
  mirrored = false;
  /** Label of the currently active camera, when available. */
  label = '';
  /** Number of video input devices detected on this device. */
  deviceCount = 0;
  private stream: MediaStream | null = null;
  private lastTimestamp = -1;
  private currentDeviceId: string | null = null;
  private cameras: CameraOption[] = [];

  constructor(video: HTMLVideoElement) {
    this.video = video;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
  }

  get ready(): boolean {
    return this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && this.video.videoWidth > 0;
  }

  get videoWidth(): number {
    return this.video.videoWidth;
  }

  get videoHeight(): number {
    return this.video.videoHeight;
  }

  /** Index of the active camera within listCameras() (-1 if unknown). */
  get currentIndex(): number {
    return this.cameras.findIndex((c) => c.deviceId === this.currentDeviceId);
  }

  /** Monotonic millisecond timestamp for MediaPipe's VIDEO running mode. */
  get timestamp(): number {
    const t = Math.round(this.video.currentTime * 1000);
    this.lastTimestamp = t > this.lastTimestamp ? t : this.lastTimestamp + 1;
    return this.lastTimestamp;
  }

  resetTimestamp(): void {
    this.lastTimestamp = -1;
  }

  /** Lists all cameras available in the browser (front, back, built-in, USB, etc.). */
  async listCameras(): Promise<CameraOption[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    const seen = new Set<string>();
    const options: CameraOption[] = [];
    for (const device of devices) {
      if (device.kind !== 'videoinput' || !device.deviceId || seen.has(device.deviceId)) continue;
      seen.add(device.deviceId);
      options.push({ deviceId: device.deviceId, label: device.label });
    }
    this.cameras = options;
    this.deviceCount = options.length;
    return options;
  }

  /**
   * Starts the camera. The first call always uses the simplest `{ video: true }`
   * constraint so the browser's permission prompt works reliably on laptops and
   * desktops (strict facingMode/HD constraints can hang before permission is
   * granted). Once permission is granted, we optionally upgrade to the rear
   * camera on multi-camera phones and best-effort HD via applyConstraints().
   */
  async start(opts: StartOptions = {}): Promise<void> {
    const facing = opts.facing ?? this.facing;
    const previous = this.stream;
    const isFirst = previous === null;
    await this.listCameras();

    let stream: MediaStream | null = null;

    if (!isFirst && opts.deviceId) {
      stream = await this.open({ audio: false, video: { deviceId: { exact: opts.deviceId } } }, 3500).catch(() => null);
      if (!stream && opts.strict) throw new CameraError('Could not open the selected camera.');
    } else if (!isFirst && facing === 'environment' && this.cameras.length > 1) {
      stream = await this.openRear(3500);
    }

    if (!stream && !opts.strict) {
      // No timeout here: the user may take their time responding to the permission prompt.
      try {
        stream = await this.open({ audio: false, video: true });
      } catch (err) {
        throw new CameraError(explainCameraError(err));
      }
    }
    if (!stream) throw new CameraError('Could not open the selected camera.');

    // On a phone with multiple cameras, prefer the rear camera on first start.
    if (isFirst && !opts.deviceId && facing === 'environment' && this.cameras.length > 1) {
      const track = stream.getVideoTracks()[0];
      const label = track?.label || '';
      if (track?.getSettings().facingMode !== 'environment' && !/back|rear/i.test(label)) {
        const rear = await this.openRear(3500);
        if (rear) {
          for (const t of stream.getTracks()) t.stop();
          stream = rear;
        }
      }
    }

    // Best-effort HD / 30 fps on the active track (no new permission prompt, no failure if unsupported).
    const activeTrack = stream.getVideoTracks()[0];
    if (activeTrack?.applyConstraints) {
      try {
        await activeTrack.applyConstraints({
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        });
      } catch {
        // Keep the stream as-is.
      }
    }

    // Only now release the old camera, so a failed switch never leaves the feed blank.
    if (previous) {
      for (const t of previous.getTracks()) t.stop();
    }
    this.stream = stream;
    // Keep timestamps monotonically increasing across camera switches for MediaPipe.

    const settings = activeTrack?.getSettings() ?? {};
    this.currentDeviceId = settings.deviceId ?? opts.deviceId ?? null;
    const actualFacing = settings.facingMode;
    const known = this.cameras.find((c) => c.deviceId === this.currentDeviceId);
    const trackLabel = activeTrack?.label || '';
    const displayLabel = trackLabel || known?.label || '';
    this.label = displayLabel || (facing === 'user' ? 'Front camera' : 'Back camera');

    // Prefer hardware facing; on laptops/desktops (no facing mode) mirror front-facing
    // webcams by default unless the label clearly indicates a rear camera.
    const rearLabel = /back|rear|environment/i.test(this.label);
    const frontLabel = /front|user|face|facetime|built-?in|integrated/i.test(this.label);
    this.mirrored =
      actualFacing === 'user' ||
      (actualFacing !== 'environment' && (rearLabel ? false : frontLabel || facing === 'user'));
    this.facing =
      actualFacing === 'environment' ? 'environment' :
      actualFacing === 'user' ? 'user' :
      rearLabel ? 'environment' : 'user';

    // Labels become available after permission is granted; refresh the device list.
    void this.listCameras();

    this.video.srcObject = stream;
    await this.video.play();
    await this.waitForFrame();
  }

  /**
   * Cycles through every physical camera on the device (front, back, built-in,
   * USB webcam). Falls back to toggling facingMode on platforms such as iOS
   * Safari that expose only one video input entry for multiple cameras.
   */
  async switchCamera(): Promise<SwitchResult> {
    const devices = await this.listCameras();
    const before = this.currentDeviceId;

    if (devices.length > 1) {
      const currentIndex = devices.findIndex((d) => d.deviceId === before);
      for (let step = 1; step < devices.length; step++) {
        const next = devices[(currentIndex + step + devices.length) % devices.length];
        try {
          await this.start({ deviceId: next.deviceId, strict: true });
          if (this.currentDeviceId !== before || currentIndex === -1) {
            return { changed: true, label: this.label, count: devices.length };
          }
        } catch (err) {
          console.warn('Could not open camera', next.label || next.deviceId, err);
        }
      }
    }

    // Single-entry device list: toggle facingMode (works on iOS Safari).
    const nextFacing: CameraFacing = this.facing === 'environment' ? 'user' : 'environment';
    try {
      await this.start({ facing: nextFacing, strict: true });
      if (this.currentDeviceId !== before || this.facing === nextFacing) {
        return { changed: true, label: this.label, count: Math.max(1, devices.length) };
      }
    } catch (err) {
      console.warn('Facing-mode switch failed', err);
    }
    return { changed: false, label: this.label, count: Math.max(1, devices.length) };
  }

  stop(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  private async open(constraints: MediaStreamConstraints, timeoutMs?: number): Promise<MediaStream> {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new CameraError(cameraSecurityMessage() ?? 'This browser does not support camera access.');
    }
    if (timeoutMs === undefined) {
      return navigator.mediaDevices.getUserMedia(constraints);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Camera request timed out'));
      }, timeoutMs);
      navigator.mediaDevices.getUserMedia(constraints).then(
        (stream) => {
          if (settled) {
            for (const track of stream.getTracks()) track.stop();
            return;
          }
          settled = true;
          window.clearTimeout(timer);
          resolve(stream);
        },
        (err) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  private async openRear(timeoutMs: number): Promise<MediaStream | null> {
    const rear = this.cameras.find((c) => /back|rear|environment/i.test(c.label));
    if (rear) {
      try {
        return await this.open({ audio: false, video: { deviceId: { exact: rear.deviceId } } }, timeoutMs);
      } catch {
        // Fall through to facingMode.
      }
    }
    // Skip the rear-facing probe on desktop webcams/USB cameras.
    const desktopOnly =
      this.cameras.length > 0 &&
      this.cameras.every((c) => /webcam|usb|integrated|built-?in/i.test(c.label));
    if (desktopOnly) return null;
    try {
      return await this.open({ audio: false, video: { facingMode: { exact: 'environment' } } }, Math.min(timeoutMs, 1800));
    } catch {
      return null;
    }
  }

  private waitForFrame(): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new CameraError('The camera started but no video frames arrived.'));
      }, 8000);
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        window.clearTimeout(timeout);
        this.video.removeEventListener('loadeddata', onLoaded);
      };
      this.video.addEventListener('loadeddata', onLoaded, { once: true });
    });
  }
}
