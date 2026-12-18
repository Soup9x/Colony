import { expect, it } from 'vitest';
import { SDK_API_VERSION } from './index.ts';

it('targets colonyApi 1', () => expect(SDK_API_VERSION).toBe(1));
