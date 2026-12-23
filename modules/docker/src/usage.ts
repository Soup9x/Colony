import type { Format } from '@colony/sdk';
import type { ContainerView } from './docker.ts';

/** CPU as text, of one core; empty when there's no reading (a stopped container). */
export const cpuText = (c: Pick<ContainerView, 'cpuPercent'>): string =>
  c.cpuPercent === undefined ? '' : `${c.cpuPercent.toFixed(1)}%`;

/** Memory in use as text; empty when there's no reading. */
export const memText = (
  c: Pick<ContainerView, 'memBytes'>,
  f: Pick<Format, 'bytes'> | undefined,
): string => (c.memBytes === undefined || !f ? '' : f.bytes(c.memBytes));

/** "2.5% · 340 MB" for one line; empty when nothing was measured. */
export function usageText(
  c: Pick<ContainerView, 'cpuPercent' | 'memBytes'>,
  f: Pick<Format, 'bytes'> | undefined,
): string {
  const parts: string[] = [cpuText(c), memText(c, f)];
  return parts.filter(Boolean).join(' · ');
}
