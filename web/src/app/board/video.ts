/**
 * Plays a widget's live video (`context.playVideo`): fragmented MP4 from Colony's socket into a
 * Media Source. Stays close to live, connects again by itself, and disconnects while nobody can
 * see it (another tab, scrolled away), so that no camera streams for nothing.
 */
import type { VideoState } from '@colony/sdk';

export type { VideoState };

/** Seconds of video kept behind the picture, and how far behind live it may get. */
const KEEP_SEC = 10;
const LAG_SEC = 2;
const MAX_BACKOFF_MS = 30_000;
/** Scrolling past or a glance at another tab shouldn't restart it. */
const HIDE_AFTER_MS = 4000;

type MediaSourceClass = typeof MediaSource;
/** iPhones only have the managed kind. */
const mediaSource = (): MediaSourceClass | undefined => {
  const w = window as unknown as Record<string, MediaSourceClass | undefined>;
  return w.ManagedMediaSource ?? w.MediaSource;
};

const urlOf = (board: number, item: string) =>
  `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/v1/widget-items/${board}/${encodeURIComponent(item)}/video`;

export function playVideo(
  board: number,
  item: string,
  video: HTMLVideoElement,
  onState: (state: VideoState) => void,
): { stop(): void } {
  let stopped = false;
  let socket: WebSocket | null = null;
  let backoff = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let onScreen = true;
  let watching = false;
  /** Ends the current Media Source. */
  let release: () => void = () => {};

  video.muted = true;
  video.playsInline = true;
  video.disableRemotePlayback = true;

  const finish = (state: VideoState) => {
    stopped = true;
    disconnect();
    unlisten();
    onState(state);
  };

  function show(mime: string): (chunk: ArrayBuffer) => void {
    release();
    const Media = mediaSource()!;
    const media = new Media();
    const url = URL.createObjectURL(media);
    const queue: ArrayBuffer[] = [];
    let buffer: SourceBuffer | null = null;
    let gone = false;
    let started = false;

    const pump = () => {
      if (gone || !buffer || buffer.updating || media.readyState !== 'open') return;
      try {
        const { buffered } = buffer;
        if (buffered.length) {
          const end = buffered.end(buffered.length - 1);
          const start = buffered.start(buffered.length - 1);
          // Behind live (it was paused, or the network stalled), or before the first picture.
          if (video.currentTime < start || end - video.currentTime > LAG_SEC)
            video.currentTime = Math.max(start, end - 0.3);
          if (!started) {
            started = true;
            void video.play().catch(() => {});
          }
          if (video.currentTime - buffered.start(0) > KEEP_SEC * 2) {
            buffer.remove(0, video.currentTime - KEEP_SEC);
            return;
          }
        }
        const next = queue.shift();
        if (next) buffer.appendBuffer(next);
      } catch {
        // The browser gave up on this stream: start over.
        socket?.close();
      }
    };
    media.addEventListener(
      'sourceopen',
      () => {
        if (gone) return;
        buffer = media.addSourceBuffer(mime);
        buffer.addEventListener('updateend', pump);
        pump();
      },
      { once: true },
    );
    video.src = url;
    release = () => {
      gone = true;
      release = () => {};
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      video.load();
    };
    return (chunk) => {
      queue.push(chunk);
      pump();
    };
  }

  function connect() {
    clearTimeout(timer);
    if (stopped || socket || !watching) return;
    onState({ state: 'connecting' });
    const ws = new WebSocket(urlOf(board, item));
    ws.binaryType = 'arraybuffer';
    socket = ws;
    let append: ((chunk: ArrayBuffer) => void) | null = null;
    let problem = '';
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (socket !== ws) return;
      if (typeof e.data !== 'string') return append?.(e.data);
      const msg = JSON.parse(e.data) as {
        type: string;
        mime?: string;
        message?: string;
        reason?: 'remote';
      };
      if (msg.type === 'start') {
        if (!mediaSource()?.isTypeSupported(msg.mime!))
          return finish({ state: 'unavailable', reason: 'format' });
        append = show(msg.mime!);
      } else if (msg.type === 'unavailable')
        finish({ state: 'unavailable', reason: msg.reason ?? 'remote' });
      else if (msg.type === 'error') problem = msg.message ?? '';
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (stopped || !watching) return;
      onState({ state: 'retrying', message: problem });
      timer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    };
  }

  function disconnect() {
    clearTimeout(timer);
    const ws = socket;
    socket = null;
    ws?.close();
    release();
  }

  const onPlaying = () => {
    backoff = 1000;
    if (!stopped) onState({ state: 'playing' });
  };
  /** Browsers pause video of their own accord (power saving); a live picture goes on. */
  const onPause = () => {
    if (!stopped && watching && video.src && !document.hidden) void video.play().catch(() => {});
  };
  const look = () => {
    clearTimeout(hideTimer);
    if (onScreen && !document.hidden) {
      if (watching) return;
      watching = true;
      backoff = 1000;
      connect();
    } else if (watching) {
      hideTimer = setTimeout(() => {
        watching = false;
        disconnect();
      }, HIDE_AFTER_MS);
    }
  };
  const observer = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)!.isIntersecting;
    look();
  });
  const unlisten = () => {
    clearTimeout(hideTimer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', look);
    video.removeEventListener('playing', onPlaying);
    video.removeEventListener('pause', onPause);
  };

  video.addEventListener('playing', onPlaying);
  video.addEventListener('pause', onPause);
  document.addEventListener('visibilitychange', look);
  // The element may not have been laid out yet: the observer says when it is on screen.
  observer.observe(video);

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unlisten();
      disconnect();
    },
  };
}
