// Narrow replacement for the `viem/chains` barrel (wired up in metro.config.js).
//
// The barrel re-exports every chain viem knows — ~300 definitions plus the
// Tempo ABIs — ~550 KB of source that the app never reads. Only these nine
// chains are imported anywhere in the app (rg "viem/chains"), so the metro
// resolver points `viem/chains` here. Deep imports bypass viem's exports map
// through the FILE_RESOLVED rule in metro.config.js.
//
// Plain JS on purpose: typecheck resolves `viem/chains` to viem's own barrel
// (which exports the same objects with the same types), so this file needs no
// type surface of its own.
export { arbitrum } from "viem/_esm/chains/definitions/arbitrum.js";
export { avalanche } from "viem/_esm/chains/definitions/avalanche.js";
export { base } from "viem/_esm/chains/definitions/base.js";
export { baseSepolia } from "viem/_esm/chains/definitions/baseSepolia.js";
export { bsc } from "viem/_esm/chains/definitions/bsc.js";
export { gnosis } from "viem/_esm/chains/definitions/gnosis.js";
export { mainnet } from "viem/_esm/chains/definitions/mainnet.js";
export { optimism } from "viem/_esm/chains/definitions/optimism.js";
export { polygon } from "viem/_esm/chains/definitions/polygon.js";
