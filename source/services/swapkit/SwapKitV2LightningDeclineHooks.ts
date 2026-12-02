// services/swapkit/SwapKitV2LightningDeclineHooks.ts
// How the pending tracker tells the Lightning send store that a user cancelled
// a funding prompt (#1780). Injected by SwapKitV2LightningResume, which owns the
// v2 Lightning send records: importing the store into the tracker would pull
// the Arkade SDK into every tracker consumer.
//
// Its own module with no imports: the tracker reaches the resume module through
// a cycle (tracker -> executors -> Arkade send -> Arkade wallet -> Lightning
// resume), so when the tracker is the first of them to load, the resume module
// registers its hooks before the tracker's own variables exist and the web app
// stops at start ("Cannot access 'lightningSendDeclineHooks' before
// initialization"). A module without imports is always fully loaded first.

export type V2LightningSendDeclineHooks = {
  mark: (orderId: string) => Promise<void>;
  clear: (orderId: string) => Promise<void>;
};

let hooks: V2LightningSendDeclineHooks | null = null;

export function setV2LightningSendDeclineHooks(next: V2LightningSendDeclineHooks | null): void {
  hooks = next;
}

export function v2LightningSendDeclineHooksNow(): V2LightningSendDeclineHooks | null {
  return hooks;
}
