/**
 * Web no-op: every browser this app targets implements `TextEncoder` and
 * `TextDecoder` natively. The native polyfill (and its ~600 KB of encoding
 * tables) is only needed on Hermes, so this file replaces it on web.
 */
export {};
