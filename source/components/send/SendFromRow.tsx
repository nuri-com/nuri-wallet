// The amount screens' "From" chip: which balance pays this send (operation.html
// boards 1, 3, 4). Centred under the figure; with more than one balance able to
// pay the recipient it opens "Pay from", a sheet of exactly those with what each
// holds, the current one ticked. Picking one may open another amount screen
// (the host decides). A select only sets a state, so the sheet has no Close: it
// closes when a row is picked or the dimmed area is tapped. With nothing to
// pick it is the chip's label, picture and value as information: no wash, no
// caret, no tap (board 16's "To Euro").
import { type ReactNode, useState } from "react";
import { type ImageSourcePropType, useWindowDimensions } from "react-native";

import {
  Button,
  ButtonText,
  Header,
  IconAvatar,
  List,
  ListAction,
  ListActionLeadingAvatar,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  Pressable,
  Scroll,
  SelectTrigger,
  SelectTriggerAvatar,
  SelectTriggerChevron,
  SelectTriggerLabel,
  SelectTriggerValue,
  Text,
  Topbar,
  TopbarTitle,
  View,
} from "@ds";

import DsSheetHost from "../DsSheetHost";
import { getAppLocale, t } from "../../lib/i18n";
import type { SendBalance } from "../../lib/send/sendRouting";

// A public payment method has no account balance and may use the wallet icon.
type SendRowOption<K extends string> = {
  key: K;
  label: string;
  sublabel?: string;
  image?: ImageSourcePropType;
};

export type SendBalanceOption<K extends string = SendBalance> = Required<SendRowOption<K>>;

type Props<K extends string> = {
  /** Every balance that can pay this recipient; none = the chip only states `current`. */
  options?: (SendRowOption<K> & { displayLabel?: ReactNode; disabled?: boolean })[];
  /** Review can open the same picker, and confirming the current row counts too. */
  confirmation?: {
    label: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
  };
  current: K;
  /** What the chip states when `options` does not list `current`. */
  fallback: { label: string; image?: ImageSourcePropType; displayLabel?: ReactNode };
  disabled?: boolean;
  onPick?: (key: K) => void;
};

/** A balance with nothing to pick, in the chip's place: "From Euro", "To Euro". */
export function SendFixedBalance({
  label,
  value,
  image,
}: {
  label: string;
  value: ReactNode;
  image?: ImageSourcePropType;
}) {
  return (
    <View direction="row" align="center" justify="center" gap="sm" height="md" paddingX="lg">
      <Text size="sm" emphasis muted>
        {label}
      </Text>
      {image ? <IconAvatar size="sm" source={image} /> : <IconAvatar size="sm" icon="wallet" />}
      <Text size="sm" emphasis>
        {value}
      </Text>
    </View>
  );
}

export default function SendFromRow<K extends string = SendBalance>({
  options = [],
  confirmation,
  current,
  fallback,
  disabled,
  onPick,
}: Props<K>) {
  // On narrow pay pages, trade the chip's side padding for the network name.
  const { width } = useWindowDimensions();
  const [localOpen, setLocalOpen] = useState(false);
  const open = confirmation?.open ?? localOpen;
  const setOpen = confirmation?.onOpenChange ?? setLocalOpen;
  const selected = options.find((option) => option.key === current);
  // Pay links keep the current method visible while the alternatives scroll.
  const pinned = confirmation ? selected : undefined;
  const label = confirmation?.label ?? t("screen.MoveSheet.from");
  const value = selected?.label ?? fallback.label;
  const displayLabel = (selected ?? fallback).displayLabel ?? value;
  const image = selected?.image ?? fallback.image;
  const pickable = options.length >= (confirmation ? 1 : 2) && !!onPick;
  const pick = (key: K) => {
    setOpen(false);
    if (confirmation || key !== current) onPick?.(key);
  };
  const row = (option: (typeof options)[number]) => {
    const action = {
      disabled: option.disabled,
      accessibilityLabel: option.sublabel ? `${option.label}, ${option.sublabel}` : option.label,
      onPress: () => pick(option.key),
    };
    // ListAction forces single-line text. Let long names and exact amounts
    // wrap beside the confirmation button.
    if (confirmation) {
      return (
        <Pressable
          key={option.key}
          {...action}
          direction="row"
          align="center"
          gap="md"
          padding="md"
          radius="lg"
          variant="ghost"
          pressColor
          disabledOpacity
        >
          {option.image ? (
            <IconAvatar source={option.image} />
          ) : (
            <IconAvatar icon="wallet" variant="outline" />
          )}
          <View direction="column" align="stretch" fill="grow-shrink">
            <Text size="md" emphasis flow="wrap">
              {option.displayLabel ?? option.label}
            </Text>
            {option.sublabel ? (
              <Text size="sm" muted>
                {option.sublabel}
              </Text>
            ) : null}
          </View>
        </Pressable>
      );
    }
    return (
      <ListAction key={option.key} {...action}>
        <ListActionLeadingAvatar source={option.image} />
        <ListActionText>{option.label}</ListActionText>
        <ListActionTextMuted>{option.sublabel}</ListActionTextMuted>
        {option.key === current ? <ListActionTrailIcon name="check-circle" /> : null}
      </ListAction>
    );
  };
  return (
    <>
      <View direction="row" align="center" justify="center">
        {pickable ? (
          <SelectTrigger
            variant={confirmation && width < 360 ? "ghost" : "subtle"}
            onPress={() => setOpen(true)}
            disabled={disabled}
            accessibilityLabel={confirmation?.label ?? t("screen.MoveSheet.sourceAccountA11yLabel")}
            accessibilityValue={
              selected?.sublabel ? `${selected.label}, ${selected.sublabel}` : value
            }
          >
            <SelectTriggerLabel>{label}</SelectTriggerLabel>
            {image ? <SelectTriggerAvatar source={image} /> : <SelectTriggerAvatar name="wallet" />}
            <SelectTriggerValue>{displayLabel}</SelectTriggerValue>
            <SelectTriggerChevron name="caret-down" />
          </SelectTrigger>
        ) : (
          // One balance can pay: nothing to open.
          <SendFixedBalance label={label} value={displayLabel} image={image} />
        )}
      </View>
      <DsSheetHost visible={open && pickable} onClose={() => setOpen(false)} mode="sheet">
        <Header chrome="transparent">
          <Topbar surface="transparent" layout="fluid">
            <TopbarTitle>
              {confirmation?.label ?? t("screen.HomeScreen.scanChoiceTitle")}
            </TopbarTitle>
          </Topbar>
        </Header>
        {pinned ? (
          <View paddingX="sm" paddingTop="md">
            <View direction="row" align="center" chrome="strong" radius="lg" paddingEnd="md">
              <View fill="grow-shrink">{row(pinned)}</View>
              <Button
                variant="solid"
                size="sm"
                disabled={pinned.disabled}
                onPress={() => pick(pinned.key)}
              >
                <ButtonText>
                  {t("screen.MoveSheet.next").toLocaleLowerCase(getAppLocale())}
                </ButtonText>
              </Button>
            </View>
          </View>
        ) : null}
        <Scroll safeAreaBottom>
          <View
            direction="column"
            align="stretch"
            paddingTop={pinned ? undefined : "md"}
            paddingBottom="lg"
          >
            <List>{options.filter((option) => option !== pinned).map(row)}</List>
          </View>
        </Scroll>
      </DsSheetHost>
    </>
  );
}
