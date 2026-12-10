// What WalletConnect currently asks the user. The service pushes prompts in, the
// host component shows the first one and answers it; nothing here touches keys.
import type { WcRequest } from "../../lib/walletconnect/wcPolicy";

export type WcSite = { name: string; url: string; icon: string | null };

/** Whether the site is who it says it is (WalletConnect Verify). */
export type WcTrust = "valid" | "unknown" | "invalid";

export type WcPrompt =
  | {
      /** A site asked for something this wallet cannot do; nothing to answer. */
      key: string;
      kind: "unsupported";
      site: WcSite;
    }
  | {
      key: string;
      kind: "proposal";
      site: WcSite;
      trust: WcTrust;
      chains: number[];
    }
  | {
      key: string;
      kind: "request";
      site: WcSite;
      trust: WcTrust;
      request: WcRequest;
      /** Token facts read from the chain for a transfer/approval, when available. */
      token: { symbol: string; decimals: number } | null;
    };

export type WcSessionInfo = { topic: string; site: WcSite; chains: number[] };

type Snapshot = { prompts: WcPrompt[]; sessions: WcSessionInfo[] };

let snapshot: Snapshot = { prompts: [], sessions: [] };
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of [...listeners]) listener();
};

export const walletConnectStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): Snapshot => snapshot,
  setSessions(sessions: WcSessionInfo[]) {
    snapshot = { ...snapshot, sessions };
    emit();
  },
  pushPrompt(prompt: WcPrompt) {
    if (snapshot.prompts.some((p) => p.key === prompt.key)) return;
    snapshot = { ...snapshot, prompts: [...snapshot.prompts, prompt] };
    emit();
  },
  removePrompt(key: string) {
    if (!snapshot.prompts.some((p) => p.key === key)) return;
    snapshot = { ...snapshot, prompts: snapshot.prompts.filter((p) => p.key !== key) };
    emit();
  },
  reset() {
    snapshot = { prompts: [], sessions: [] };
    emit();
  },
};
