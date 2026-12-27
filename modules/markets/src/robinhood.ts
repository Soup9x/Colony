import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import type { Sdk } from '@colony/sdk';
import { getJson, list, MarketsError, num, obj, str } from './web.ts';

/**
 * Robinhood's own Crypto Trading API: https://docs.robinhood.com/crypto/trading/. Its keys carry
 * the permissions their owner ticks, and Colony asks for one: reading holdings. This file sends
 * GET requests to that one address only, so nothing here can trade, whatever the key may do.
 * Stocks aren't in it: Robinhood's only other way in is made for AI agents and can place trades.
 */

const HOST = 'https://trading.robinhood.com';
const HOLDINGS = '/api/v1/crypto/trading/holdings/';
const TTL = 60_000;
const SECRET = 'robinhood';
const PENDING = 'robinhood-new';
const MAX_PAGES = 10;

/** An Ed25519 key as Robinhood writes it: the bare 32 bytes, in base64. */
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
export const keyOf = (seed: string): KeyObject =>
  createPrivateKey({
    key: Buffer.concat([PKCS8, Buffer.from(seed, 'base64')]),
    format: 'der',
    type: 'pkcs8',
  });
export const publicOf = (seed: string) =>
  createPublicKey(keyOf(seed))
    .export({ format: 'der', type: 'spki' })
    .subarray(-32)
    .toString('base64');
const newSeed = () =>
  generateKeyPairSync('ed25519')
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .subarray(-32)
    .toString('base64');

export const signature = (seed: string, message: string) =>
  sign(null, Buffer.from(message), keyOf(seed)).toString('base64');

interface Login {
  apiKey: string;
  seed: string;
}
export interface Held {
  symbol: string;
  units: number;
}

async function read(sdk: Sdk, login: Login): Promise<Held[]> {
  const held = new Map<string, number>();
  let path: string | null = HOLDINGS;
  for (let page = 0; path && page < MAX_PAGES; page++) {
    const at: string = path;
    // Signed when it's sent: Robinhood takes a timestamp for 30 seconds.
    const r = await getJson(sdk, 'Robinhood', HOST + at, () => {
      const now = String(Math.floor(Date.now() / 1000));
      return {
        'x-api-key': login.apiKey,
        'x-timestamp': now,
        'x-signature': signature(login.seed, `${login.apiKey}${now}${at}GET`),
      };
    });
    if (r.status === 401)
      throw new MarketsError(
        "Robinhood doesn't accept the key. It may be deleted, expired or made with another public key; connect again on the Robinhood page of this module.",
        'key',
      );
    if (r.status === 403)
      throw new MarketsError(
        "The Robinhood key may not read holdings. Tick that permission in Robinhood's crypto settings.",
        'key',
      );
    if (r.status === 429)
      throw new MarketsError("Robinhood's limit is used up for now. Colony tries again.", 'limit');
    if (!r.ok) throw new MarketsError(`Robinhood has a problem (HTTP ${r.status}).`);
    const body = obj(r.body);
    if (!Array.isArray(body.results))
      throw new MarketsError('Robinhood gave an answer Colony does not understand.');
    for (const h of list(body.results)) {
      const symbol = str(h.asset_code).toUpperCase();
      const units = num(h.total_quantity);
      if (symbol && units) held.set(symbol, (held.get(symbol) ?? 0) + units);
    }
    path = nextPath(str(body.next));
  }
  return [...held].map(([symbol, units]) => ({ symbol, units }));
}

/** The next page, if it's really the same list at Robinhood: the key is sent along. */
function nextPath(next: string): string | null {
  if (!next) return null;
  let url: URL;
  try {
    url = new URL(next);
  } catch {
    return null;
  }
  // Robinhood's own examples write it without the last slash.
  const path = url.pathname.replace(/\/?$/, '/');
  return url.origin === HOST && path === HOLDINGS ? HOLDINGS + url.search : null;
}

let login: Login | null | undefined;
let kept: { at: number; value: Promise<Held[]> } | null = null;

export function forgetRobinhood() {
  login = undefined;
  kept = null;
}

async function loginOf(sdk: Sdk): Promise<Login | null> {
  if (login === undefined) {
    const s = await sdk.secrets.get(SECRET);
    login = s ? (JSON.parse(s) as Login) : null;
  }
  return login;
}

/** Null when no account is connected. Kept for a minute, whoever asks; a failure too. */
export async function readHoldings(sdk: Sdk): Promise<Held[] | null> {
  const l = await loginOf(sdk);
  if (!l) return null;
  if (!kept || Date.now() - kept.at > TTL - 5_000) {
    const value = read(sdk, l);
    kept = { at: Date.now(), value };
    value
      .then(
        () => sdk.status.set({ state: 'up' }),
        // Only what stays wrong until someone does something.
        (err: Error) =>
          err instanceof MarketsError && err.kind === 'key'
            ? sdk.status.set({ state: 'degraded', reason: err.message })
            : undefined,
      )
      .catch(() => {});
  }
  return kept.value;
}

export async function setup(sdk: Sdk) {
  const pending = await sdk.secrets.get(PENDING);
  return {
    connected: (await loginOf(sdk)) !== null,
    /** For Robinhood's page. The private half never leaves Colony. */
    publicKey: pending ? publicOf(pending) : null,
  };
}

export async function makeKey(sdk: Sdk): Promise<string> {
  const seed = newSeed();
  await sdk.secrets.set(PENDING, seed);
  return publicOf(seed);
}

/** Tries the key first: a connection that works stays until the new one does. */
export async function connect(sdk: Sdk, apiKey: string): Promise<number> {
  const seed = await sdk.secrets.get(PENDING);
  if (!seed) throw new MarketsError('Make a key pair first (step 1).');
  const next = { apiKey: apiKey.trim(), seed };
  const held = await read(sdk, next);
  await sdk.secrets.set(SECRET, JSON.stringify(next));
  await sdk.secrets.delete(PENDING);
  login = next;
  kept = { at: Date.now(), value: Promise.resolve(held) };
  await sdk.status.set({ state: 'up' });
  return held.length;
}

export async function disconnect(sdk: Sdk) {
  await sdk.secrets.delete(SECRET);
  await sdk.secrets.delete(PENDING);
  forgetRobinhood();
  await sdk.status.set({ state: 'up' });
}
