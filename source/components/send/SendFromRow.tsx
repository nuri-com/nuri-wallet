// The amount screens' "From" chip: which balance pays this send (operation.html
// boards 1, 3, 4). Centred under the figure; with more than one balance able to
// pay the recipient it opens "Pay from", a sheet of exactly those with what each
// holds, the current one ticked. Picking one may open another amount screen
// (the host decides). A select only sets a state, so the sheet has no Close: it
// closes when a row is picked or the dimmed area is tapped. With nothing to
// pick it is the chip's label, picture and value as information: no wash, no
// caret, no tap (board 16's "To Euro").
import { useState } from "react";
import type { ImageSourcePropType } from "react-native";

import {
  Header,
  IconAvatar,
  List,
  ListAction,
  ListActionLeadingAvatar,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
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
import { t } from "../../lib/i18n";
import type { SendBalance } from "../../lib/send/sendRouting";

export type SendBalanceOption<K extends string = SendBalance> = {
  key: K;
  label: string;
  /** What the balance holds, formatted ("€ 100.00", "₿ 318 000 · € 299.86"). */
  sublabel: string;
  image: ImageSourcePropType;
};

type Props<K extends string> = {
  /** Every balance that can pay this recipient; none = the chip only states `current`. */
  options?: SendBalanceOption<K>[];
  current: K;
  /** What the chip states when `options` does not list `current`. */
  fallback: { label: string; image: ImageSourcePropType };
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
  value: string;
  image: ImageSourcePropType;
}) {
  return (
    <View direction="row" align="center" justify="center" gap="sm" height="md" paddingX="lg">
      <Text size="sm" emphasis muted>
        {label}
      </Text>
      <IconAvatar size="sm" source={image} />
      <Text size="sm" emphasis>
        {value}
      </Text>
    </View>
  );
}

export default function SendFromRow<K extends string = SendBalance>({
  options,
  current,
  fallback,
  disabled,
  onPick,
}: Props<K>) {
  const [open, setOpen] = useState(false);
  const selected = options?.find((option) => option.key === current);
  const value = selected?.label ?? fallback.label;
  const image = selected?.image ?? fallback.image;
  const pickable = !!options && options.length > 1 && !!onPick;
  return (
    <>
      <View direction="row" align="center" justify="center">
        {pickable ? (
          <SelectTrigger
            variant="subtle"
            onPress={() => setOpen(true)}
            disabled={disabled}
            accessibilityLabel={t("screen.MoveSheet.sourceAccountA11yLabel")}
            accessibilityValue={selected ? `${selected.label}, ${selected.sublabel}` : value}
          >
            <SelectTriggerLabel>{t("screen.MoveSheet.from")}</SelectTriggerLabel>
            <SelectTriggerAvatar source={image} />
            <SelectTriggerValue>{value}</SelectTriggerValue>
            <SelectTriggerChevron name="caret-down" />
          </SelectTrigger>
        ) : (
          // One balance can pay: nothing to open.
          <SendFixedBalance label={t("screen.MoveSheet.from")} value={value} image={image} />
        )}
      </View>
      <DsSheetHost visible={open && pickable} onClose={() => setOpen(false)} mode="sheet">
        <Header chrome="transparent">
          <Topbar surface="transparent" layout="fluid">
            <TopbarTitle>{t("screen.HomeScreen.scanChoiceTitle")}</TopbarTitle>
          </Topbar>
        </Header>
        <Scroll safeAreaBottom>
          <View direction="column" align="stretch" paddingTop="md" paddingBottom="lg">
            <List>
              {(options ?? []).map((option) => (
                <ListAction
                  key={option.key}
                  accessibilityLabel={`${option.label}, ${option.sublabel}`}
                  onPress={() => {
                    setOpen(false);
                    if (option.key !== current) onPick?.(option.key);
                  }}
                >
                  <ListActionLeadingAvatar source={option.image} />
                  <ListActionText>{option.label}</ListActionText>
                  <ListActionTextMuted>{option.sublabel}</ListActionTextMuted>
                  {option.key === current ? <ListActionTrailIcon name="check-circle" /> : null}
                </ListAction>
              ))}
            </List>
          </View>
        </Scroll>
      </DsSheetHost>
    </>
  );
}
