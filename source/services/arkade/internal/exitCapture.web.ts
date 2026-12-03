// Web side of exitCapture.ts: the SDK's IndexedDB repository (its own
// database, never the wallet one). Same capture mode as native, and the same
// recovery from a failed first open (retryingVirtualTxRepository).
import { IndexedDBVirtualTxRepository, type StorageConfig } from "@arkade-os/sdk";
import type { VirtualTxRepository } from "@arkade-os/sdk";
import { retryingVirtualTxRepository } from "./exitCaptureHooks";

export type ArkadeExitCaptureStorage = Pick<
  StorageConfig,
  "virtualTxRepository" | "exitDataCapture"
>;

export function exitCaptureStorage(repository: VirtualTxRepository): ArkadeExitCaptureStorage {
  return { virtualTxRepository: repository, exitDataCapture: { mode: "full" } };
}

let cached: ArkadeExitCaptureStorage | null = null;

export function getArkadeExitCaptureStorage(): ArkadeExitCaptureStorage {
  if (!cached) {
    cached = exitCaptureStorage(
      retryingVirtualTxRepository(() => new IndexedDBVirtualTxRepository()),
    );
  }
  return cached;
}
