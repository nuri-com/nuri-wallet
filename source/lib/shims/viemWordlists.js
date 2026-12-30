// Narrow replacement for viem's accounts/wordlists.js barrel (wired up in
// metro.config.js).
//
// viem/accounts re-exports all ten BIP-39 wordlists (~280 KB of source,
// ~250 KB in the bundle) whenever anything imports `viem/accounts` — and the
// app imports it 17 times just for `privateKeyToAccount`. The wallet only
// ever uses English mnemonics (its BIP-39 path in @arkade-os/sdk imports the
// English wordlist directly), so the other nine never need to ship.
//
// Plain JS on purpose: typecheck resolves `viem/accounts` to viem's own
// barrel; only the metro manifest changes.
export { wordlist as english } from "@scure/bip39/wordlists/english";
