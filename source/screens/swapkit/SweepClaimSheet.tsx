import type { FC } from "react";
import { useState } from "react";
import { Button, ButtonText, View } from "@ds";

import DsSheetHost from "../../components/DsSheetHost";
import MoneyFigureCard from "../../components/MoneyFigureCard";
import { HeadingTop } from "../../components/receive/ReceiveParts";
import { t } from "../../lib/i18n";
import { claimSwapKitSweep } from "../../services/swapkit/SwapKitV2SweepService";
import type { SwapKitV2SweepResult } from "../../services/swapkit/SwapKitV2SweepService";
import AppFooter from "../../components/AppFooter";

/**
 * Fullscreen "Money found" claim sheet (swap_sweep): the title in the top row
 * with Close on the right, the found amount on one card (its mark, the figure,
 * the display-currency value under it), one CTA in the footer (Lennard, 24 Nov
 * 2026: the new design, no illustration).
 *
 * One tap arms the sweep and the screen closes as soon as the first order is
 * adopted — the claim is the user's whole part in it. Each conversion then runs
 * as a normal tracked swap: the global move-status pill names the step it is on
 * and the pending rows carry it, exactly as an ordinary move does. Holding this
 * screen until every order settled was a wait with nothing in it.
 */

type Props = {
  visible: boolean;
  onClose: () => void;
  result: SwapKitV2SweepResult | null;
  /** The found amount, when the caller states it instead of a sweep result. */
  figure?: { amount: string; detail?: string | null; logo?: number | null };
  /** The caller's own claim (the card's other currency): runs instead of the sweep. */
  onClaim?: () => Promise<void>;
};

const USD_FLAG = require("../../assets/flags/usa.png");

/** A sweep result states its total in dollars. */
const sweepFigure = (value: unknown) => {
  const usd = Number(value);
  return Number.isFinite(usd) && usd > 0
    ? { amount: `$ ${usd.toFixed(2)}`, logo: USD_FLAG }
    : { amount: "" };
};

const SweepClaimSheet: FC<Props> = ({ visible, onClose, result, figure, onClaim }) => {
  const [busy, setBusy] = useState(false);

  const claim = async () => {
    if (busy) return;
    setBusy(true);
    // The first adopted order closes this screen; the rest of the run continues
    // without it. Guarded so a later outcome branch cannot close a second time.
    let closed = false;
    const handOff = () => {
      if (closed) return;
      closed = true;
      setBusy(false);
      onClose();
    };
    if (onClaim) {
      // The sheet closes at once; the status pill and the balances carry the
      // withdrawal from here.
      handOff();
      void onClaim().catch((e) => {
        console.log(`[SweepClaim] claim failed: ${e instanceof Error ? e.message : String(e)}`);
      });
      return;
    }
    try {
      // No success callback: `started` counts transfers SUBMITTED, not swaps
      // completed. The conversion runs afterwards and the pending rows carry it.
      const { started, refusedLocally, unresolved, refunded } = await claimSwapKitSweep(handOff);
      if (closed) return;
      // Stay open only when the run is a SETTLED refusal: nothing started, this
      // app said no, and nothing was left hanging. That verdict repeats on every
      // later scan, so closing would report success over money that never moved
      // and then re-offer the same balance forever. The button returns to idle;
      // no error text, per the flow spec.
      //
      // A single unresolved item disqualifies that: an item the server could not
      // arm, or a funding transfer whose outcome is unknown, may well succeed
      // next time, and a mixed run must not be held open on the strength of the
      // one balance that was refused. Those close, like a throw does, and the
      // normal rescan re-offers whatever is still there.
      if (started <= 0 && refunded <= 0 && refusedLocally > 0 && unresolved === 0) {
        console.log(`[SweepClaim] ${refusedLocally} balance(s) refused locally — sheet stays open`);
        return;
      }
      handOff();
    } catch (e) {
      // No error surfaces here (flow spec): detection re-offers on the next
      // check; the sheet just closes calmly.
      console.log(`[SweepClaim] arm failed: ${e instanceof Error ? e.message : String(e)}`);
      handOff();
    } finally {
      if (!closed) setBusy(false);
    }
  };

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <HeadingTop title={t("screen.SweepClaimSheet.title")} onClose={onClose} />
      {/* grow: the button stays at the bottom, the card at the top. */}
      <View direction="column" align="stretch" paddingX="lg" paddingTop="md" fill="grow">
        <MoneyFigureCard {...(figure ?? sweepFigure(result?.totalUsd))} />
      </View>

      <AppFooter>
        <Button
          size="lg"
          variant="solid"
          accent="lilac"
          disabled={busy}
          onPress={() => {
            void claim();
          }}
          accessibilityLabel={t("screen.SweepClaimSheet.cta")}
        >
          <ButtonText>
            {busy ? t("screen.SweepClaimSheet.claiming") : t("screen.SweepClaimSheet.cta")}
          </ButtonText>
        </Button>
      </AppFooter>
    </DsSheetHost>
  );
};

export default SweepClaimSheet;
