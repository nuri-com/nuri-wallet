/**
 * FullscreenLayer: the full-page layout for screens shown as a top-of-app
 * Layer (lock screen, payment received, passkey confirm).
 *
 * Built from the same DS parts as every other full page: a DS Screen (which
 * reports the device insets), a Header for the top inset and the shared
 * AppFooter for the bottom actions, so these screens put their buttons exactly
 * where every sheet and page does.
 *
 * With `title` and `onRequestClose` the title sits in the top row with Close
 * on the right, like every closable page of the new design (Lennard, 24 Nov
 * 2026). A screen that cannot be left draws its own centred heading instead.
 */

import type React from "react";

import { Header, IconButton, Screen, Topbar, TopbarTitle, TopbarTrailing, View } from "@ds";

import AppFooter from "./AppFooter";
import { Layer } from "./LayerHost";
import { t } from "../lib/i18n";

type Props = {
  visible: boolean;
  /** Omitted where the surface is not dismissible (the biometric lock). */
  onRequestClose?: () => void;
  /** Title in the top row with Close on the right (needs onRequestClose). */
  title?: string;
  /** Content stacks from the top (the new-design screens); otherwise it is
   *  spread over the height, title top and illustration middle (passkey confirm). */
  stackTop?: boolean;
  /** The bottom actions, rendered in the shared AppFooter. */
  footer?: React.ReactNode;
  children: React.ReactNode;
};

export default function FullscreenLayer({
  visible,
  onRequestClose,
  title,
  stackTop = false,
  footer,
  children,
}: Props) {
  const topRow = Boolean(title && onRequestClose);
  const fromTop = topRow || stackTop;
  return (
    <Layer visible={visible} onRequestClose={onRequestClose}>
      <View chrome="canvas" direction="column" align="stretch" fill="grow">
        <Screen>
          <Header safeAreaTop chrome="canvas">
            {topRow ? (
              <Topbar surface="transparent" layout="fluid">
                <TopbarTitle>{title}</TopbarTitle>
                <TopbarTrailing>
                  <IconButton
                    icon="cross"
                    variant="soft"
                    accessibilityLabel={t("common.close")}
                    onPress={onRequestClose}
                  />
                </TopbarTrailing>
              </Topbar>
            ) : null}
          </Header>
          <View
            direction="column"
            align="stretch"
            justify={fromTop ? "start" : "between"}
            gap="lg"
            paddingX="lg"
            paddingTop={topRow ? "md" : "xl"}
            paddingBottom="lg"
            fill="grow"
          >
            {children}
          </View>
          {footer ? <AppFooter>{footer}</AppFooter> : null}
        </Screen>
      </View>
    </Layer>
  );
}
