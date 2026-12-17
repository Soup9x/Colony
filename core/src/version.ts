/** Core version, injected at image build time via COLONY_BUILD_VERSION; falls back to dev. */
export const CORE_VERSION: string = process.env.COLONY_BUILD_VERSION ?? '0.0.0-dev';

/** Major version of the module SDK contract this core implements. */
export const COLONY_API = 1;
