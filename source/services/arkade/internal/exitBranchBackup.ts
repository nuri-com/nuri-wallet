// Captured exit branches (#1652 T1) in the Nostr exit backup (#1630).
//
// Each unspent coin's branch is the chain of pre-signed virtual txs that
// brings it onchain. With these on the relays, a restored device can build an
// exit with the Arkade indexer gone. Pure apart from the repository passed in,
// so packing and import are tested without relays or SQLite.
import type { VirtualTx, VirtualTxRepository } from "@arkade-os/sdk";
import { bytesToHex } from "../../../lib/bytes";
import { sha256 } from "../../../lib/crypto";

export type ExitBranchBackup = { txid: string; vout: number; txs: VirtualTx[] };

// Plaintext JSON per chunk event. The encrypted event is base64url of this
// plus a fixed header, so it stays well under the 100k relay content cap.
export const EXIT_BRANCH_CHUNK_CHARS = 60_000;
// A ceiling on events per publish (~3.8 MB of branches). Past it the coins
// left out are named in the exit event and logged, never silently dropped.
export const EXIT_BRANCH_MAX_CHUNKS = 64;

type StoredVtxoRow = { txid?: unknown; vout?: unknown; isSpent?: unknown; spentBy?: unknown };

/** Unspent coins in the wallet's `vtxos:` rows, deduplicated, in stable order. */
export function unspentOutpointsFromStorage(
  items: readonly { key: string; value: string }[],
): { txid: string; vout: number }[] {
  const seen = new Map<string, { txid: string; vout: number }>();
  for (const item of items) {
    if (!item.key.includes("vtxos:")) continue;
    let rows: unknown;
    try {
      rows = JSON.parse(item.value);
    } catch {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    for (const row of rows as StoredVtxoRow[]) {
      if (!row || typeof row.txid !== "string" || !Number.isInteger(row.vout)) continue;
      if (row.isSpent === true || (typeof row.spentBy === "string" && row.spentBy)) continue;
      const vout = row.vout as number;
      seen.set(`${row.txid}:${vout}`, { txid: row.txid, vout });
    }
  }
  return [...seen.values()].sort((a, b) =>
    a.txid === b.txid ? a.vout - b.vout : a.txid < b.txid ? -1 : 1,
  );
}

/** The stored branch of every unspent coin that has one. */
export async function collectExitBranches(
  repo: Pick<VirtualTxRepository, "getBranch">,
  outpoints: readonly { txid: string; vout: number }[],
): Promise<ExitBranchBackup[]> {
  const out: ExitBranchBackup[] = [];
  for (const outpoint of outpoints) {
    const txs = await repo.getBranch(outpoint);
    // A branch without any PSBT body has nothing to broadcast from.
    if (txs.length && txs.some((tx) => tx.psbt)) out.push({ ...outpoint, txs });
  }
  return out;
}

export type PackedExitBranches = {
  /** sha256 (hex) of the whole serialized set: names it and proves it whole. */
  id: string;
  /** The serialized set cut into pieces; every piece is needed to read it. */
  parts: string[];
  /** Branches in the set. */
  included: number;
  /** Coins left out because the set reached `maxParts`, as `txid:vout`. */
  omitted: string[];
};

function digestHex(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

/**
 * The whole branch set as one JSON document cut into `partChars` pieces, so a
 * branch of any size travels complete. A set past `maxParts` pieces keeps the
 * leading branches whole and names the coins left out; it never cuts one.
 */
export function packExitBranches(
  branches: readonly ExitBranchBackup[],
  partChars = EXIT_BRANCH_CHUNK_CHARS,
  maxParts = EXIT_BRANCH_MAX_CHUNKS,
): PackedExitBranches {
  const budget = partChars * maxParts;
  const kept: ExitBranchBackup[] = [];
  const omitted: string[] = [];
  // JSON.stringify of the array: brackets, the items, a comma between each.
  let size = 2;
  for (const branch of branches) {
    const cost = JSON.stringify(branch).length + (kept.length ? 1 : 0);
    if (omitted.length || size + cost > budget) {
      omitted.push(`${branch.txid}:${branch.vout}`);
      continue;
    }
    kept.push(branch);
    size += cost;
  }
  if (!kept.length) return { id: "", parts: [], included: 0, omitted };
  const json = JSON.stringify(kept);
  const parts: string[] = [];
  for (let at = 0; at < json.length; at += partChars) parts.push(json.slice(at, at + partChars));
  return { id: digestHex(json), parts, included: kept.length, omitted };
}

/**
 * The branch set back from its pieces. Null unless every piece is there and
 * they join into exactly the document `id` names.
 */
export function unpackExitBranches(
  id: string,
  parts: readonly (string | null | undefined)[],
): unknown[] | null {
  if (!id || !parts.length || parts.some((part) => typeof part !== "string")) return null;
  const json = (parts as string[]).join("");
  if (digestHex(json) !== id) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isBranch(value: unknown): value is ExitBranchBackup {
  const b = value as ExitBranchBackup;
  return (
    !!b &&
    typeof b.txid === "string" &&
    Number.isInteger(b.vout) &&
    Array.isArray(b.txs) &&
    b.txs.every((tx) => tx && typeof tx.txid === "string")
  );
}

/**
 * Writes restored branches into the repository the SDK reads at exit time.
 * Never replaces a branch this device already holds: a local one is at least
 * as fresh as the backup.
 */
export async function importExitBranches(
  repo: Pick<VirtualTxRepository, "hasBranch" | "upsertVirtualTxs" | "setBranch">,
  branches: readonly unknown[],
): Promise<number> {
  let imported = 0;
  for (const branch of branches) {
    if (!isBranch(branch)) continue;
    const outpoint = { txid: branch.txid, vout: branch.vout };
    if (await repo.hasBranch(outpoint)) continue;
    await repo.upsertVirtualTxs(branch.txs);
    await repo.setBranch(
      outpoint,
      branch.txs.map((tx, position) => ({
        vtxoTxid: branch.txid,
        vtxoVout: branch.vout,
        virtualTxid: tx.txid,
        position,
      })),
    );
    imported += 1;
  }
  return imported;
}
