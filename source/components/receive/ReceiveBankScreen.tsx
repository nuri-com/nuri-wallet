// @screen receive.bank
// "From your bank" (home-receive-add.html): Back and the centred title, where
// the money lands on a soft card, then the account holder, IBAN and BIC as plain rows, each with its
// copy button. A UK account adds its sort code and account number, and the
// SWIFT account for wires from abroad its own rows (#264).
import { useState } from "react";
import { Scroll, Text, View } from "@ds";

import DsSheetHost from "../DsSheetHost";
import { BackTop, DetailRow, Rows } from "./ReceiveParts";
import { copyToClipboard } from "../../lib/copyToClipboard";
import { t } from "../../lib/i18n";
import { formatIbanForDisplay } from "../../lib/ibanFormat";
import { type OwnNameOnlyRails, ownNameOnlyNoticeKey } from "../../lib/wirex/inboundThirdParty";
import type { SwiftBankDetails } from "../../lib/wirex/swiftAccount";
import { formatSortCodeInput } from "../../lib/wirex/ukPayments";

const K = "screen.Receive";

type Props = {
  visible: boolean;
  onBack: () => void;
  onClose: () => void;
  holderName: string | null;
  // Rails where Wirex reports third-party payments as not active; each one
  // shown here gets its own sender notice.
  ownNameOnly?: OwnNameOnlyRails;
  iban: string | null;
  bic: string | null;
  sortCode: string | null;
  accountNumber: string | null;
  swiftBank: SwiftBankDetails | null;
};

export default function ReceiveBankScreen({
  visible,
  onBack,
  onClose,
  holderName,
  ownNameOnly,
  iban,
  bic,
  sortCode,
  accountNumber,
  swiftBank,
}: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const copyAction = (key: string, value: string) => ({
    icon: copied === key ? ("check-circle" as const) : ("copy" as const),
    a11y: t("common.copy"),
    onPress: () => {
      void copyToClipboard(value).then((ok) => {
        if (!ok) return;
        setCopied(key);
        setTimeout(() => setCopied((now) => (now === key ? null : now)), 1500);
      });
    },
  });
  // The wire's beneficiary is the name Wirex holds on the SWIFT row, shown
  // only when it is not the holder already listed at the top.
  const swiftHolder =
    swiftBank?.accountHolder &&
    swiftBank.accountHolder.toLowerCase() !== (holderName ?? "").trim().toLowerCase()
      ? swiftBank.accountHolder
      : null;
  const notices = [
    iban ? ownNameOnlyNoticeKey("sepa", ownNameOnly) : null,
    sortCode && accountNumber ? ownNameOnlyNoticeKey("uk", ownNameOnly) : null,
  ].filter((key) => key !== null);
  const swiftCurrency = swiftBank?.currency ? ` (${swiftBank.currency})` : "";
  const rows = [
    holderName ? (
      <DetailRow
        key="holder"
        label={t("screen.WirexCard.accountHolderLabel")}
        value={holderName}
        action={copyAction("holder", holderName)}
      />
    ) : null,
    iban ? (
      <DetailRow
        key="iban"
        label={t("screen.WirexCard.ibanLabel")}
        value={formatIbanForDisplay(iban)}
        action={copyAction("iban", iban)}
      />
    ) : null,
    bic ? (
      <DetailRow
        key="bic"
        label={t("screen.WirexCard.bicLabel")}
        value={bic}
        action={copyAction("bic", bic)}
      />
    ) : null,
    sortCode && accountNumber ? (
      <DetailRow
        key="sort"
        label={t("screen.WirexCard.sortCodeLabel")}
        value={formatSortCodeInput(sortCode)}
        action={copyAction("sort", sortCode)}
      />
    ) : null,
    sortCode && accountNumber ? (
      <DetailRow
        key="account"
        label={t("screen.WirexCard.accountNumberLabel")}
        value={accountNumber}
        action={copyAction("account", accountNumber)}
      />
    ) : null,
    swiftBank ? (
      <DetailRow
        key="swiftAccount"
        label={`${t("screen.WirexCard.swiftAccountLabel")}${swiftCurrency}`}
        value={swiftBank.accountNumber}
        action={copyAction("swiftAccount", swiftBank.accountNumber)}
      />
    ) : null,
    swiftHolder ? (
      <DetailRow
        key="swiftHolder"
        label={`${t("screen.WirexCard.accountHolderLabel")} (SWIFT)`}
        value={swiftHolder}
        action={copyAction("swiftHolder", swiftHolder)}
      />
    ) : null,
    swiftBank ? (
      <DetailRow
        key="swiftCode"
        label={t("screen.WirexCard.swiftCodeLabel")}
        value={swiftBank.bic}
        action={copyAction("swiftCode", swiftBank.bic)}
      />
    ) : null,
    swiftBank?.reference ? (
      <DetailRow
        key="swiftReference"
        label={t("screen.WirexCard.swiftReferenceLabel")}
        value={swiftBank.reference}
        action={copyAction("swiftReference", swiftBank.reference)}
      />
    ) : null,
  ];
  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <BackTop title={t(`${K}.fromBank`)} onBack={onBack} />
      <Scroll safeAreaBottom>
        <View direction="column" align="stretch" gap="lg" paddingX="lg" paddingBottom="lg">
          <View variant="soft" radius="lg" padding="lg" direction="column" gap="xs">
            <Text size="sm" muted>
              {t(`${K}.bankNoteLands`)}
            </Text>
            {notices.map((key) => (
              <Text key={key} size="sm" muted>
                {t(key)}
              </Text>
            ))}
          </View>
          {iban || (sortCode && accountNumber) || swiftBank ? (
            <Rows>{rows}</Rows>
          ) : (
            <Text size="md" muted>
              {t("screen.CardScreen.ibanUnavailable")}
            </Text>
          )}
        </View>
      </Scroll>
    </DsSheetHost>
  );
}
