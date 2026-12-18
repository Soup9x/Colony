/**
 * JSON-RPC 2.0 over Node's IPC channel, used in both directions between the core and a
 * module worker. Only Node builtins and plain JS here: the sandboxed worker loads this file.
 */

export interface RpcRequest {
  jsonrpc: '2.0';
  id?: number;
  method: string;
  params?: unknown;
}
export interface RpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: { code?: string; [k: string]: unknown } };
}
export type RpcMessage = RpcRequest | RpcResponse;

export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_APP_ERROR = -32000;
export const RPC_TIMEOUT = -32001;
export const RPC_CLOSED = -32002;

/** An error that crosses the IPC boundary. `code` is a stable string (`ERR_PERMISSION`, ...). */
export class RpcError extends Error {
  readonly code: string;
  readonly rpcCode: number;
  readonly data: Record<string, unknown> | undefined;
  constructor(
    message: string,
    code = 'ERR_MODULE',
    rpcCode: number = RPC_APP_ERROR,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.rpcCode = rpcCode;
    this.data = data;
  }
}

export type RpcHandler = (method: string, params: unknown) => unknown;

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

export class RpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed: string | null = null;
  private readonly send: (msg: RpcMessage) => void;
  private readonly handler: RpcHandler;
  private readonly defaultTimeoutMs: number;

  constructor(send: (msg: RpcMessage) => void, handler: RpcHandler, defaultTimeoutMs = 10_000) {
    this.send = send;
    this.handler = handler;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  /** Call a method on the other side. Rejects with RpcError on error, timeout or close. */
  call<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError(this.closed, 'ERR_CLOSED', RPC_CLOSED));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new RpcError(`${method} timed out after ${timeoutMs} ms`, 'ERR_TIMEOUT', RPC_TIMEOUT),
        );
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new RpcError(
            `Couldn't send ${method}: ${(err as Error).message}`,
            'ERR_CLOSED',
            RPC_CLOSED,
          ),
        );
      }
    });
  }

  /** Fire-and-forget message (no response). */
  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    try {
      this.send({ jsonrpc: '2.0', method, params });
    } catch {
      /* channel gone; the supervisor notices */
    }
  }

  /** Feed every incoming message here. */
  handle(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || (raw as RpcMessage).jsonrpc !== '2.0') return;
    const msg = raw as RpcMessage;
    if ('method' in msg && typeof msg.method === 'string') {
      void this.dispatch(msg);
      return;
    }
    const res = msg as RpcResponse;
    const p = typeof res.id === 'number' ? this.pending.get(res.id) : undefined;
    if (!p) return;
    this.pending.delete(res.id);
    clearTimeout(p.timer);
    if (res.error) {
      p.reject(
        new RpcError(
          String(res.error.message),
          typeof res.error.data?.code === 'string' ? res.error.data.code : 'ERR_MODULE',
          res.error.code,
          res.error.data,
        ),
      );
    } else {
      p.resolve(res.result);
    }
  }

  private async dispatch(req: RpcRequest): Promise<void> {
    let result: unknown;
    let error: RpcResponse['error'];
    try {
      result = await this.handler(req.method, req.params);
    } catch (err) {
      const e = err as Partial<RpcError> & { message?: string };
      error = {
        code: e instanceof RpcError ? e.rpcCode : RPC_APP_ERROR,
        message: String(e?.message ?? err),
        data: {
          ...(e instanceof RpcError ? e.data : {}),
          code: typeof e?.code === 'string' ? e.code : 'ERR_MODULE',
        },
      };
    }
    if (req.id === undefined) return; // notification
    try {
      this.send(
        error
          ? { jsonrpc: '2.0', id: req.id, error }
          : { jsonrpc: '2.0', id: req.id, result: result ?? null },
      );
    } catch {
      /* channel gone */
    }
  }

  /** Reject everything in flight (worker exited). */
  close(reason: string): void {
    this.closed = reason;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new RpcError(reason, 'ERR_CLOSED', RPC_CLOSED));
      this.pending.delete(id);
    }
  }
}
