// components/send/SendToTopbar.tsx
// The amount screen's top bar: Back on the left (the recipient is the step
// before), "Send to" centred over who is paid (the name in emphasis, the handle
// or address muted beside it, at the button text size: Emin, 24 Nov 2026,
// #1413), nothing on the right. operation.html boards 1,
// 6 and 17-23. A screen opened with no recipient step keeps its Close instead.
import type { ReactNode } from "react";

import { Header, Text, Topbar, TopbarCenter, TopbarLeading, TopbarTrailing, View } from "@ds";

import { t } from "../../lib/i18n";
import type { SendHeader } from "../../lib/send/sendHeader";

type Props = {
  header: SendHeader;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Another screen's own title in the same bar ("Buy bitcoin", "Top up"). */
  titleText?: string;
};

export default function SendToTopbar({
  header,
  leading = null,
  trailing = null,
  titleText,
}: Props) {
  const title =
    titleText ??
    t(
      header.title === "invoice"
        ? "screen.SendRecipientSheet.kindInvoice"
        : "component.SendToTopbar.sendTo",
    );
  return (
    <Header safeAreaTop chrome="canvas">
      <Topbar surface="transparent" layout="centered">
        <TopbarLeading>{leading}</TopbarLeading>
        <TopbarCenter>
          <View direction="column" align="center">
            <Text size="lg" emphasis align="center" flow="truncate" lines={1}>
              {title}
            </Text>
            {header.name || header.detail ? (
              <View direction="row" align="center" gap="xs">
                {header.name ? (
                  <Text size="md" emphasis flow="truncate" lines={1}>
                    {header.name}
                  </Text>
                ) : null}
                {header.detail ? (
                  <Text size="md" muted flow="truncate" lines={1}>
                    {header.detail}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        </TopbarCenter>
        <TopbarTrailing>{trailing}</TopbarTrailing>
      </Topbar>
    </Header>
  );
}
