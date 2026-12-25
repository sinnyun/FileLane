/**
 * Cordis exposes services through a "traceable" proxy that wraps function
 * arguments and `this` bindings. Core disposers such as
 * `AssistService.registerGuideComputer` compare the stored callback against
 * the argument by identity, which fails when called through the proxy.
 *
 * `Symbol.for('cordis.original')` on a traceable proxy returns the raw
 * service instance, so registrations made by plugins stay removable.
 */
const CORDIS_ORIGINAL = Symbol.for('cordis.original');

/** Returns the raw (non-proxied) service instance when available. */
export function unwrapService<T extends object>(service: T): T {
  const original: unknown = Reflect.get(service, CORDIS_ORIGINAL);
  return typeof original === 'object' && original !== null ? (original as T) : service;
}
