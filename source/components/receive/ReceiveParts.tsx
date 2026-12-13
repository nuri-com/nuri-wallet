// The pieces the Receive and Add money screens are drawn from, as
// home-receive-add.html draws them: the first screen's Close over a large
// heading, the next screens' Back with a centred title, the soft card of
// choices (round icon, label, hint, chevron), the outline card holding the QR
// and its rows, the label-over-value row with its round action, and the
// Lightning / Onchain segmented control.
import { Fragment, type ReactNode } from "react";
import { useWindowDimensions, View as RNView } from "react-native";
import QRCode from "react-native-qrcode-svg";
import {
  Header,
  IconAvatar,
  IconButton,
  type IconName,
  NuriIcon,
  Pressable,
  Separator,
  Text,
  Topbar,
  TopbarCenter,
  TopbarLeading,
  TopbarTitle,
  TopbarTrailing,
  useNuriTheme,
  View,
} from "@ds";

import { t } from "../../lib/i18n";

/** First screen: the title in the top row with Close on the right, like
 *  Transaction history (Lennard, 24 Nov 2026: titles sit in the header line). */
export function HeadingTop({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <Header safeAreaTop chrome="canvas">
      <Topbar surface="transparent" layout="fluid">
        <TopbarTitle>{title}</TopbarTitle>
        <TopbarTrailing>
          <IconButton
            icon="cross"
            variant="soft"
            accessibilityLabel={t("common.close")}
            onPress={onClose}
          />
        </TopbarTrailing>
      </Topbar>
    </Header>
  );
}

/** A step down, like the send steps: soft Back on the left, the title centred
 *  at the top-row size, an optional pill right. */
export function BackTop({
  title,
  onBack,
  trailing = null,
}: {
  title: string;
  onBack: () => void;
  trailing?: ReactNode;
}) {
  return (
    <Header safeAreaTop chrome="canvas">
      <Topbar surface="transparent" layout="centered">
        <TopbarLeading>
          <IconButton
            icon="chevron-left"
            variant="soft"
            accessibilityLabel={t("common.back")}
            onPress={onBack}
          />
        </TopbarLeading>
        <TopbarCenter>
          <Text size="lg" emphasis align="center" flow="truncate" lines={1}>
            {title}
          </Text>
        </TopbarCenter>
        <TopbarTrailing>{trailing}</TopbarTrailing>
      </Topbar>
    </Header>
  );
}

// `logo`: a picture instead of the icon (the bitcoin logo the home draws
// bitcoin with, so "From a bitcoin wallet" reads as the same money).
export type Choice = { key: string; icon: IconName; logo?: number; label: string; hint: string };

/** The soft card of choices, one line between them. */
export function ChoiceCard({
  items,
  onSelect,
}: {
  items: Choice[];
  onSelect: (key: string) => void;
}) {
  return (
    <View variant="soft" radius="lg" paddingX="md" direction="column" align="stretch">
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 ? <Separator /> : null}
          <Pressable
            onPress={() => onSelect(item.key)}
            accessibilityLabel={`${item.label}, ${item.hint}`}
            direction="row"
            align="center"
            gap="md"
            paddingY="md"
          >
            {item.logo ? (
              <IconAvatar source={item.logo} />
            ) : (
              <IconAvatar icon={item.icon} variant="outline" />
            )}
            {/* One line each, so every choice row has the same height
                (Lennard, 24 Nov 2026). */}
            <View direction="column" fill="grow-shrink" gap="xs">
              <Text size="md" flow="truncate" lines={1}>
                {item.label}
              </Text>
              <Text size="sm" muted flow="truncate" lines={1}>
                {item.hint}
              </Text>
            </View>
            <NuriIcon name="chevron-right" />
          </Pressable>
        </Fragment>
      ))}
    </View>
  );
}

/** The outline card a QR and its rows sit in. */
export function InfoCard({ children }: { children: ReactNode }) {
  return (
    <View variant="outline" radius="lg" padding="lg" direction="column" align="stretch" gap="sm">
      {children}
    </View>
  );
}

export type RowAction = { icon: IconName; onPress: () => void; a11y: string };

/** Label over value, an optional note under it, a round action on the right.
 *  `wrap` lets the value run over as many lines as it needs instead of one
 *  truncated line — an address must be readable in full on a narrow phone. */
export function DetailRow({
  label,
  value,
  note,
  action,
  wrap = false,
}: {
  label: string;
  value: ReactNode;
  note?: string | null;
  action?: RowAction | null;
  wrap?: boolean;
}) {
  return (
    <View direction="row" align="center" gap="md" paddingY="md">
      <View direction="column" fill="grow-shrink" gap="xs">
        <Text size="sm" muted>
          {label}
        </Text>
        {wrap ? (
          <Text size="md" chrome="transparent" flow="wrap">
            {value}
          </Text>
        ) : (
          <Text size="md" flow="truncate" lines={1}>
            {value}
          </Text>
        )}
        {note ? (
          <Text size="sm" muted>
            {note}
          </Text>
        ) : null}
      </View>
      {/* A plain glyph at the end of the value, as home-receive-add.html
          draws it: a round button took the room the value needs (the IBAN
          was cut off). */}
      {action ? (
        <Pressable
          onPress={action.onPress}
          accessibilityLabel={action.a11y}
          padding="sm"
          radius="full"
          pressColor
        >
          <NuriIcon name={action.icon} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Rows with a line between them. */
export function Rows({ children }: { children: ReactNode[] }) {
  const shown = children.filter(Boolean);
  return (
    <View direction="column" align="stretch">
      {shown.map((child, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of rows
        <Fragment key={index}>
          {index > 0 ? <Separator /> : null}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

/** Two choices on one track; the chosen one is the light pill. */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <View variant="soft" radius="lg" padding="xs" direction="row" gap="xs">
      {options.map((option) => {
        const on = option.key === value;
        return (
          <Pressable
            key={option.key}
            role="tab"
            selected={on}
            accessibilityLabel={option.label}
            onPress={() => onChange(option.key)}
            fill="grow"
          >
            <View
              // No shadow on the chosen pill: the raised elevation smeared a
              // grey cast over the track on device (Lennard, 2026-11-23).
              chrome={on ? "canvas" : "transparent"}
              radius="md"
              paddingY="sm"
              align="center"
            >
              <Text size="md" emphasis={on} muted={!on}>
                {option.label}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The QR on its soft square, the kind of payment marked in the middle. */
export function QrSquare({
  value,
  mark,
  errorCorrection = "H",
  large = false,
}: {
  value: string;
  mark?: IconName;
  errorCorrection?: "M" | "H";
  large?: boolean;
}) {
  const theme = useNuriTheme();
  const { width, height } = useWindowDimensions();
  // The compact size leaves room for Receive's rows and button. Dense
  // invoices need more pixels per square to scan on low-resolution screens.
  const side = Math.round(Math.min(width * 0.42, height * 0.24, 200) * (large ? 1.5 : 1));
  const badge = Math.round(side * 0.2);
  return (
    <View align="center">
      <View variant="soft" radius="lg" padding="md">
        <RNView
          style={{ width: side, height: side, alignItems: "center", justifyContent: "center" }}
        >
          <QRCode
            value={value}
            size={side}
            ecl={errorCorrection}
            color={theme.chrome.canvas.fg}
            backgroundColor="transparent"
          />
          {mark ? (
            <RNView
              style={{
                position: "absolute",
                width: badge,
                height: badge,
                borderRadius: badge / 4,
                backgroundColor: theme.chrome.canvas.fg,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <NuriIcon name={mark} color={theme.chrome.canvas.bg} dimension={badge * 0.5} />
            </RNView>
          ) : null}
        </RNView>
      </View>
    </View>
  );
}
