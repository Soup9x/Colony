import tls from 'node:tls';
import { RpcError } from '@colony/sdk/ipc';
import { addressGuard, trustedWith, type Resolver } from './http.js';

/**
 * sdk.tls.connect, run by the core on a module's behalf: one encrypted connection to a device
 * that doesn't speak HTTP. The caller has checked the host against what the admin approved. As
 * for http, the certificate is always checked, and never a loopback or link-local address.
 */
export const TLS_LIMITS = {
  /** Connections at a time. */
  perModule: 16,
  writeBytes: 64 * 1024,
  defaultTimeoutMs: 10_000,
  maxTimeoutMs: 60_000,
  /** What a device may send per second; beyond that the connection waits. */
  bytesPerSecond: 4 * 1024 * 1024,
  /** Not taken by the device: give up. */
  unsentBytes: 1024 * 1024,
} as const;

export interface TlsRequest {
  host: string;
  port: number;
  serverName?: string;
  caCert?: string;
  maxVersion?: 'TLSv1.2';
  timeoutMs?: number;
}

export interface OpenTls {
  /** Hand over what arrives from now on. */
  start(): void;
  write(data: Buffer): void;
  /** End it; the sink hears nothing more. */
  close(): void;
}

export interface TlsSink {
  data(chunk: Buffer): void;
  close(error: RpcError | null): void;
}

export function openTls(
  to: TlsRequest,
  allow: string[],
  resolver: Resolver | undefined,
  sink: TlsSink,
): Promise<OpenTls> {
  const { host, port } = to;
  const guard = addressGuard(host, allow, resolver);
  if (guard.denied) {
    return Promise.reject(new RpcError(`Connecting to ${host} is not allowed.`, 'ERR_PERMISSION'));
  }
  const where = `${host}:${port}`;
  const ca = to.caCert ? trustedWith(to.caCert) : undefined;
  const servername = to.serverName ?? (/^[\d.]+$|:/.test(host) ? undefined : host);

  return new Promise((resolve, reject) => {
    let open = false;
    let over = false;
    let failure: RpcError | null = null;
    let second = 0;
    let taken = 0;
    let resume: ReturnType<typeof setTimeout> | undefined;

    const socket = tls.connect({
      host,
      port,
      lookup: guard.lookup as never,
      // Always checked, name included: no caller, and so no module, can turn this off.
      rejectUnauthorized: true,
      ...(servername ? { servername } : {}),
      ...(ca ? { ca, allowPartialTrustChain: true } : {}),
      ...(to.maxVersion ? { maxVersion: to.maxVersion } : {}),
    } as tls.ConnectionOptions);

    const timer = setTimeout(
      () => {
        failure = new RpcError(`${where} didn't answer.`, 'ERR_TIMEOUT');
        socket.destroy();
      },
      Math.min(Math.max(to.timeoutMs ?? TLS_LIMITS.defaultTimeoutMs, 100), TLS_LIMITS.maxTimeoutMs),
    );
    const close = () => {
      over = true;
      clearTimeout(timer);
      clearTimeout(resume);
      socket.destroy();
    };

    socket.on('error', (e: NodeJS.ErrnoException) => (failure ??= explain(e, where)));
    socket.on('close', () => {
      clearTimeout(timer);
      clearTimeout(resume);
      if (over) return;
      over = true;
      if (open) sink.close(failure);
      else reject(failure ?? new RpcError(`${where} closed the connection.`, 'ERR_TLS'));
    });
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      open = true;
      socket.setKeepAlive(true, 30_000);
      resolve({
        start() {
          socket.on('data', (d: Buffer) => {
            if (over) return;
            const now = Math.floor(Date.now() / 1000);
            if (now !== second) [second, taken] = [now, 0];
            taken += d.length;
            sink.data(d);
            if (taken < TLS_LIMITS.bytesPerSecond) return;
            socket.pause();
            resume = setTimeout(() => socket.resume(), 1000 - (Date.now() % 1000));
          });
        },
        write(data) {
          if (over) return;
          socket.write(data);
          if (socket.writableLength > TLS_LIMITS.unsentBytes) {
            failure = new RpcError(`${where} stopped reading.`, 'ERR_TLS');
            socket.destroy();
          }
        },
        close,
      });
    });
  });
}

/** What went wrong, for the module: the code tells certificates from an absent device. */
function explain(e: NodeJS.ErrnoException, where: string): RpcError {
  if (e.code === 'ERR_PERMISSION') return new RpcError(e.message, 'ERR_PERMISSION');
  if (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID')
    return new RpcError(`The certificate of ${where} is for another name.`, 'ERR_CERTIFICATE_NAME');
  if (/CERT|SIGNATURE|ISSUER/.test(e.code ?? ''))
    return new RpcError(
      `The certificate of ${where} isn't trusted (${e.code}).`,
      'ERR_CERTIFICATE',
    );
  return new RpcError(`Couldn't connect to ${where}: ${e.code ?? e.message}.`, 'ERR_TLS');
}
