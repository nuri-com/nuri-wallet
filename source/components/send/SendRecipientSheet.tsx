// @screen send.recipient
// The first step of every send: who it goes to. The step's front lists the
// ways in (scan or paste), the people picked
// most recently and a way to everyone else; search finds contacts, Nuri users
// and any typed address, name or invoice; "New recipient" asks what kind of
// account it is. The recipient comes back as every address they can be paid
// at; which balance pays, and whether that needs a swap, is the amount step's
// business. A saved bank account or card is paid by Visa & Banking instead.
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";
import * as Clipboard from "expo-clipboard";

import {
  Button,
  ButtonText,
  Header,
  IconButton,
  type IconName,
  List,
  ListAction,
  ListActionLeadingAvatar,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  Scroll,
  Text,
  TextField,
  TextFieldButton,
  type TextFieldHandle,
  TextFieldIconButton,
  TextFieldLabel,
  Topbar,
  TopbarContent,
  TopbarLeading,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";

import { useAddressBookContacts } from "../AddressBookSuggestions";
import DsSheetHost from "../DsSheetHost";
import PayoutAbroadSheet from "../PayoutAbroadSheet";
import { contactAvatar, petAvatar } from "../../lib/addressBook/petAvatar";
import { t } from "../../lib/i18n";
import type { BankPayoutRail } from "../../lib/remit/bankPayoutRails";
import { createRecipientStepGate } from "../../lib/send/recipientStepGate";
import type { Contact } from "../../lib/addressBook/contact";
import { resolveEnsName } from "../../lib/qr/resolveEns";
import { checkEvmRecipient } from "../../lib/send/evmRecipientCheck";
import { namesEvmNetwork } from "../../lib/send/evmNetworks";
import {
  evm,
  namedEvm,
  parseRecipientInput,
  type RecipientInput,
} from "../../lib/send/recipientInput";
import { unsavedNuriUsers } from "../../lib/send/nuriUserSearch";
import {
  isSendableDestination,
  recipientFromContact,
  recipientFromDestinations,
  type SendRecipient,
} from "../../lib/send/sendRouting";
import {
  type RecipientRow,
  type RecipientRowKind,
  recentRecipientRows,
  recipientRowDetail,
  recipientRowKind,
  recipientRows,
  searchRecipientRows,
} from "../../lib/send/recipientRows";
import {
  type BitcoinFormKind,
  bitcoinFormKind,
  namedRecipient,
  takesName,
} from "../../lib/send/newRecipient";
import { isValidEvmAddress } from "../../lib/validation";
import { evmRecipientLookup } from "../../services/pay/evmRecipientLookup";
import { useNuriUserSearch } from "../../services/arkade/nuriUserSearch";
import { type NewRecipientKind, orderNewRecipientKinds } from "../../lib/send/newRecipientKinds";
import {
  loadRecentNewKinds,
  loadRecentRecipients,
  rememberRecentNewKind,
  rememberRecentRecipientKey,
} from "../../services/send/recentRecipients";
import AppFooter from "../AppFooter";

const K = "screen.SendRecipientSheet";

type Mode = "front" | "search" | "bitcoin" | "nuri";

type NewKind = NewRecipientKind | "more";

// The small mark on a row's avatar: what kind of account it pays.
const BADGE: Record<RecipientRowKind, { icon: IconName; surface?: "inverse" }> = {
  nuri: { icon: "nuri", surface: "inverse" },
  bitcoin: { icon: "bitcoin" },
  lightning: { icon: "lightning" },
  wallet: { icon: "wallet" },
  bank: { icon: "bank" },
  card: { icon: "card" },
};

const FORM_KIND_LABEL: Record<BitcoinFormKind, string> = {
  bitcoin: `${K}.kindBitcoin`,
  ark: `${K}.kindArk`,
  "lightning-address": `${K}.kindLightningAddress`,
  invoice: `${K}.kindInvoice`,
};

const short = (value: string) =>
  value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;

type Props = {
  visible: boolean;
  onClose: () => void;
  /** False when no balance can pay this recipient (the step stays open). */
  onRecipient: (recipient: SendRecipient) => boolean;
  /** The scanner; its result comes back into the same flow. */
  onScan: () => void;
  /** Visa & Banking can pay out: saved bank accounts and cards are offered. */
  bankReady: boolean;
  /** A saved bank account or card: paid by Visa & Banking. */
  onBankOrCard: (row: RecipientRow) => void;
  /** A new bank account or card: Visa & Banking's own form. */
  onNewBank: () => void;
  onNewCard: () => void;
  /** A scanned address no one has yet: the step opens on the Bitcoin wallet form with it. */
  prefillAddress?: string | null;
  /** Bank rails the opener runs itself, offered in the abroad picker (#1843). */
  bankRails?: { sepa: boolean; uk: boolean; card: boolean };
  /** A bank rail picked there: the opener's own flow takes over. */
  onBankRail?: (rail: BankPayoutRail) => void;
  /** What the field starts with on this open: text the scanner's Paste read
   *  but could not route itself (#1705). Opens search with it, never submitted. */
  initialEntry?: string;
};

export default function SendRecipientSheet({
  visible,
  onClose,
  onRecipient,
  onScan,
  bankReady,
  onBankOrCard,
  onNewBank,
  onNewCard,
  prefillAddress,
  bankRails,
  onBankRail,
  initialEntry,
}: Props) {
  const [mode, setMode] = useState<Mode>("front");
  // The text of the field on screen: the search, the address or the username.
  const [entry, setEntry] = useState("");
  // The optional name on the Bitcoin wallet and Nuri user forms.
  const [name, setName] = useState("");
  const [resolving, setResolving] = useState(false);
  const [notFound, setNotFound] = useState(false);
  // The lookup could not be reached: retryable, and not "no such name".
  const [lookupFailed, setLookupFailed] = useState(false);
  // A plain 0x... or ENS name of someone outside Nuri: the network must be named.
  const [needsNetwork, setNeedsNetwork] = useState(false);
  const [abroadOpen, setAbroadOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [recentKeys, setRecentKeys] = useState<string[]>([]);
  // The New recipient types picked most recently, newest first (#1874).
  const [recentKinds, setRecentKinds] = useState<string[]>([]);
  const searchRef = useRef<TextFieldHandle>(null);
  const stepGate = useRef(createRecipientStepGate());
  // The step's one completion: a pick, a typed recipient or a payout abroad.
  // Whichever comes first wins and retires any lookup still running.
  const finish = (recipient: SendRecipient) => {
    if (!stepGate.current.complete()) return;
    // Nothing can pay it: the step stays open for another recipient.
    if (!onRecipient(recipient)) stepGate.current.reset();
  };
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const contacts = useAddressBookContacts(visible);

  const clearMessages = () => {
    setResolving(false);
    setNotFound(false);
    setLookupFailed(false);
    setNeedsNetwork(false);
  };

  // Every open starts on the front, on the form for a scanned address, or on
  // search with what the scanner's Paste carried in (#1705).
  useEffect(() => {
    if (!visible) {
      // Closed: nothing may complete it any more.
      stepGate.current.complete();
      return;
    }
    stepGate.current.reset();
    setMode(prefillAddress ? "bitcoin" : initialEntry ? "search" : "front");
    setEntry(prefillAddress ?? initialEntry ?? "");
    setName("");
    setResolving(false);
    setNotFound(false);
    setLookupFailed(false);
    setNeedsNetwork(false);
    setAbroadOpen(false);
    setNewOpen(false);
    setMoreOpen(false);
    let cancelled = false;
    void loadRecentRecipients().then((keys) => {
      if (!cancelled) setRecentKeys(keys);
    });
    void loadRecentNewKinds().then((kinds) => {
      if (!cancelled) setRecentKinds(kinds);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, prefillAddress, initialEntry]);

  // Search opens with its field focused. The page renders into the overlay a
  // frame later, so the field is focused once it is there.
  // "All contacts" opens the same page as the address book, keyboard down
  // (send.html A2): the keyboard comes when the field is tapped.
  const focusSearchRef = useRef(true);
  useEffect(() => {
    if (!visible || mode !== "search") return;
    if (!focusSearchRef.current) return;
    const id = setTimeout(() => searchRef.current?.focus(), 50);
    return () => clearTimeout(id);
  }, [visible, mode]);

  const typed = entry.trim();
  const parsed = useMemo(() => parseRecipientInput(typed), [typed]);
  const formKind = mode === "bitcoin" ? bitcoinFormKind(parsed) : null;
  const rows = useMemo(
    () => recipientRows(contacts, isSendableDestination, bankReady),
    [contacts, bankReady],
  );
  const recent = useMemo(() => recentRecipientRows(rows, recentKeys), [rows, recentKeys]);
  const found = useMemo(() => searchRecipientRows(rows, typed), [rows, typed]);
  const savedCount = contacts.filter((c) => !c.deleted).length;
  // Nuri users matching what is typed in search that the book lacks.
  const search = useNuriUserSearch(entry, visible && mode === "search" && !resolving);
  const nuriUsers = useMemo(
    () => unsavedNuriUsers(search.usernames, search.prefix, contacts),
    [search.usernames, search.prefix, contacts],
  );

  const edit = (next: string) => {
    stepGate.current.edit();
    setEntry(next);
    clearMessages();
  };

  const go = (next: Mode) => {
    // Search keeps the keyboard up: its own field takes the focus.
    if (next !== "search") Keyboard.dismiss();
    stepGate.current.edit();
    setMode(next);
    setEntry("");
    setName("");
    clearMessages();
  };

  const paste = async () => {
    try {
      const clip = (await Clipboard.getStringAsync()).trim();
      if (clip) edit(clip);
    } catch {
      // Clipboard refused (permission, empty): the field stays typable.
    }
  };

  // A typed or pasted address that belongs to a saved contact is that person.
  const recipientFor = (
    destinations: SendRecipient["destinations"],
    amountSats?: string,
  ): SendRecipient => ({
    // A request naming its amount keeps its own address; the contact names the person.
    // So does an address whose network was named (`base:0x...`).
    ...recipientFromDestinations(
      contacts,
      destinations,
      Boolean(amountSats) || destinations.some(namesEvmNetwork),
    ),
    ...(amountSats ? { amountSats } : {}),
  });

  // A name typed on a form, for a recipient who is not a contact yet.
  const withName = (recipient: SendRecipient, saveName: string): SendRecipient => {
    if (!saveName.trim()) return recipient;
    const username = recipient.person?.nuriUsername;
    const known = username
      ? contacts.some((c) => !c.deleted && c.nuriUsername === username)
      : recipient.person !== null;
    return known ? recipient : namedRecipient(recipient, saveName);
  };

  // Every recipient is checked when the step continues: a name is looked up (a
  // Nuri user is paid at the addresses their username has now, never at ones
  // saved for them, #1770), and a plain 0x... is paid only as the Nuri user it
  // belongs to (#1783). A name typed on a form travels with it.
  const lookUp = async (
    input: RecipientInput | { kind: "contact"; contact: Contact },
    typed: string,
    saveName = "",
  ) => {
    const ticket = stepGate.current.beginLookup(typed);
    const stillCurrent = () => stepGate.current.lookupIsCurrent(ticket, entryRef.current);
    setResolving(true);
    setNotFound(false);
    setLookupFailed(false);
    setNeedsNetwork(false);
    try {
      const lookup = evmRecipientLookup(contacts);
      let recipient: SendRecipient | null;
      if (input.kind === "nuri-user") {
        recipient = await lookup.nuriUser(input.username);
      } else if (input.kind === "ens") {
        const address = await resolveEnsName(input.name);
        recipient =
          address && isValidEvmAddress(address)
            ? recipientFor([input.network ? namedEvm(address, input.network) : evm(address)])
            : null;
      } else if (input.kind === "contact") {
        recipient = recipientFromContact(input.contact);
      } else {
        recipient = recipientFor(input.destinations, input.amountSats);
      }
      if (!stillCurrent()) return;
      if (!recipient) {
        setNotFound(true);
        return;
      }
      // A username was just looked up: its addresses are current already.
      const checked =
        input.kind === "nuri-user" ? recipient : await checkEvmRecipient(recipient, lookup);
      if (!stillCurrent()) return;
      if (!checked) {
        setNeedsNetwork(true);
        return;
      }
      finish(withName(checked, saveName));
    } catch {
      if (stillCurrent()) setLookupFailed(true);
    } finally {
      if (stillCurrent()) setResolving(false);
    }
  };

  // A Nuri user picked from a list: their username, looked up now.
  const pickUsername = (username: string) => {
    Keyboard.dismiss();
    const handle = `@${username}`;
    edit(handle);
    entryRef.current = handle;
    void lookUp({ kind: "nuri-user", username }, handle);
  };

  const pickRow = (item: RecipientRow) => {
    Keyboard.dismiss();
    void rememberRecentRecipientKey(item.key);
    if (item.pays !== "send") {
      if (stepGate.current.complete()) onBankOrCard(item);
      return;
    }
    if (item.username) {
      pickUsername(item.username);
      return;
    }
    void lookUp({ kind: "contact", contact: item.contact }, entryRef.current);
  };

  const continueForm = () => {
    Keyboard.dismiss();
    if (mode === "bitcoin") {
      if (!parsed || !formKind) return;
      void lookUp(parsed, typed, takesName(formKind) ? name : "");
      return;
    }
    if (mode === "nuri" && parsed?.kind === "nuri-user") void lookUp(parsed, typed, name);
  };

  const pickNewKind = (key: NewKind) => {
    if (key === "more") {
      setMoreOpen(true);
      return;
    }
    setNewOpen(false);
    setMoreOpen(false);
    // The menu's next open shows this type on top.
    void rememberRecentNewKind(key);
    setRecentKinds((kinds) => [key, ...kinds.filter((kind) => kind !== key)]);
    if (key === "nuri" || key === "bitcoin") {
      go(key);
      return;
    }
    if (key === "mobile") {
      setAbroadOpen(true);
      return;
    }
    if (!stepGate.current.complete()) return;
    if (key === "bank") onNewBank();
    else onNewCard();
  };

  const formHint =
    mode === "bitcoin"
      ? formKind
        ? t(FORM_KIND_LABEL[formKind])
        : typed
          ? t(`${K}.kindNotBitcoin`)
          : null
      : mode === "nuri" && typed && parsed?.kind !== "nuri-user"
        ? t(`${K}.invalidUsername`)
        : null;
  const hint = lookupFailed
    ? t("screen.WalletSendStablecoinModal.lookupFailed")
    : needsNetwork
      ? t(`${K}.needsNetwork`)
      : notFound
        ? t(
            mode === "nuri"
              ? "screen.BitcoinSendScreen.errorUsernameNotFound"
              : "screen.WalletSendStablecoinModal.ensNotFound",
          )
        : resolving
          ? t("common.loading")
          : formHint;

  const closeButton = (
    <IconButton
      icon="cross"
      variant="soft"
      accessibilityLabel={t("common.close")}
      onPress={onClose}
    />
  );
  const backButton = (
    <IconButton
      icon="chevron-left"
      variant="soft"
      accessibilityLabel={t("common.back")}
      onPress={() => go("front")}
    />
  );

  const row = (item: RecipientRow) => {
    const badge = BADGE[item.kind];
    const detail = recipientRowDetail(item);
    return (
      <ListAction
        key={item.key}
        accessibilityLabel={`${item.contact.label}, ${detail}`}
        onPress={() => pickRow(item)}
      >
        <ListActionLeadingAvatar
          source={contactAvatar(item.contact)}
          accessory={badge.icon}
          {...(badge.surface ? { accessorySurface: badge.surface } : {})}
        />
        <ListActionText>{item.contact.label}</ListActionText>
        <ListActionTextMuted>{detail}</ListActionTextMuted>
        <ListActionTrailIcon name="chevron-right" />
      </ListAction>
    );
  };

  // "New recipient": last on the front and last in search.
  const newRecipientRow = (
    <ListAction
      accessibilityLabel={`${t(`${K}.newRecipient`)}, ${t(`${K}.newRecipientHint`)}`}
      onPress={() => {
        Keyboard.dismiss();
        setMoreOpen(false);
        setNewOpen(true);
      }}
    >
      <ListActionLeadingAvatar name="plus" variant="outline" />
      <ListActionText>{t(`${K}.newRecipient`)}</ListActionText>
      <ListActionTextMuted>{t(`${K}.newRecipientHint`)}</ListActionTextMuted>
      <ListActionTrailIcon name="chevron-right" />
    </ListAction>
  );

  // The front: the ways in, the recent people, everyone, someone new.
  const front = (
    <>
      <Header safeAreaTop chrome="canvas">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{t("actions.send")}</TopbarTitle>
          <TopbarTrailing>{closeButton}</TopbarTrailing>
        </Topbar>
      </Header>
      <Scroll>
        <View direction="column" align="stretch" gap="md" paddingBottom="xl" fill="grow">
          <View direction="column" align="stretch" paddingX="lg">
            <TextField
              value=""
              placeholder={t(`${K}.search`)}
              inputMode="search"
              accessibilityLabel={t(`${K}.search`)}
              onFocus={() => {
                focusSearchRef.current = true;
                go("search");
              }}
            />
          </View>
          <List>
            <ListAction
              accessibilityLabel={t(`${K}.scanOrPaste`)}
              onPress={() => {
                Keyboard.dismiss();
                onScan();
              }}
            >
              <ListActionLeadingAvatar name="qr-scan" variant="outline" />
              <ListActionText>{t(`${K}.scanOrPaste`)}</ListActionText>
              <ListActionTextMuted>{t(`${K}.scanOrPasteHint`)}</ListActionTextMuted>
              <ListActionTrailIcon name="chevron-right" />
            </ListAction>
            {recent.map(row)}
            {rows.length > recent.length ? (
              <ListAction
                accessibilityLabel={t(`${K}.allContacts`)}
                onPress={() => {
                  focusSearchRef.current = false;
                  Keyboard.dismiss();
                  go("search");
                }}
              >
                <ListActionLeadingAvatar name="address-book" variant="outline" />
                <ListActionText>{t(`${K}.allContacts`)}</ListActionText>
                <ListActionTextMuted>
                  {t(`${K}.savedCount`, { count: String(savedCount) })}
                </ListActionTextMuted>
                <ListActionTrailIcon name="chevron-right" />
              </ListAction>
            ) : null}
            {newRecipientRow}
          </List>
        </View>
      </Scroll>
    </>
  );

  // What is typed, as a row of its own, unless it already is a listed person.
  // A bare word reads as a username too, so it gets a row only when written as
  // a handle or when nothing else matches it.
  const typedIsListed =
    parsed?.kind === "nuri-user" &&
    (nuriUsers.includes(parsed.username) ||
      found.some((r) => r.username === parsed.username) ||
      (!typed.startsWith("@") && (found.length > 0 || nuriUsers.length > 0)));
  const typedKind: RecipientRowKind | null =
    !parsed || typedIsListed
      ? null
      : parsed.kind === "nuri-user"
        ? "nuri"
        : parsed.kind === "ens"
          ? "wallet"
          : recipientRowKind(parsed.destinations[0]);

  // Search: every contact, the Nuri users the book lacks, and what is typed.
  const searchPage = (
    <>
      <Header safeAreaTop chrome="canvas">
        <Topbar surface="transparent" layout="fluid">
          <TopbarLeading>{backButton}</TopbarLeading>
          <TopbarContent>
            <TextField
              ref={searchRef}
              size="md"
              value={entry}
              onChangeText={edit}
              placeholder={t(`${K}.search`)}
              inputMode="search"
              autoCapitalize="none"
              accessibilityLabel={t(`${K}.search`)}
            >
              {entry.length > 0 ? (
                <TextFieldIconButton
                  name="cross-circle"
                  accessibilityLabel={t("component.CountryPicker.clearSearch")}
                  onPress={() => edit("")}
                />
              ) : null}
            </TextField>
          </TopbarContent>
        </Topbar>
      </Header>
      <Scroll>
        <View
          direction="column"
          align="stretch"
          gap="sm"
          paddingTop="sm"
          paddingBottom="xl"
          fill="grow"
        >
          {hint ? (
            <View direction="column" align="stretch" paddingX="lg">
              <Text size="md" muted align="center">
                {hint}
              </Text>
            </View>
          ) : null}
          <List>
            {parsed && typedKind ? (
              <ListAction
                accessibilityLabel={typed}
                onPress={() => {
                  Keyboard.dismiss();
                  void lookUp(parsed, typed);
                }}
              >
                <ListActionLeadingAvatar
                  name={BADGE[typedKind].icon}
                  variant="soft"
                  accent="lilac"
                />
                <ListActionText>{short(typed)}</ListActionText>
                <ListActionTextMuted>{t(`${K}.payTyped`)}</ListActionTextMuted>
                <ListActionTrailIcon name="chevron-right" />
              </ListAction>
            ) : null}
            {found.map(row)}
            {nuriUsers.map((username) => (
              <ListAction
                key={username}
                accessibilityLabel={`@${username}, ${t(`${K}.notInContacts`)}`}
                onPress={() => pickUsername(username)}
              >
                <ListActionLeadingAvatar
                  source={petAvatar(username)}
                  accessory="nuri"
                  accessorySurface="inverse"
                />
                <ListActionText>{`@${username}`}</ListActionText>
                <ListActionTextMuted>{t(`${K}.notInContacts`)}</ListActionTextMuted>
                <ListActionTrailIcon name="chevron-right" />
              </ListAction>
            ))}
            {newRecipientRow}
          </List>
        </View>
      </Scroll>
    </>
  );

  // A new Bitcoin wallet or Nuri user: what to pay, and an optional name.
  const fieldLabel = t(mode === "nuri" ? `${K}.formUsername` : `${K}.formAddress`);
  const formPage = (
    <>
      <Header safeAreaTop chrome="canvas">
        <Topbar surface="transparent" layout="fluid">
          <TopbarLeading>{backButton}</TopbarLeading>
          <TopbarTitle>{t(mode === "nuri" ? `${K}.typeNuri` : `${K}.typeBitcoin`)}</TopbarTitle>
          <TopbarTrailing>{closeButton}</TopbarTrailing>
        </Topbar>
      </Header>
      <Scroll>
        <View direction="column" align="stretch" gap="md" paddingX="lg" paddingBottom="lg">
          <TextField
            value={entry}
            onChangeText={edit}
            autoCapitalize="none"
            accessibilityLabel={fieldLabel}
          >
            <TextFieldLabel>{fieldLabel}</TextFieldLabel>
            <TextFieldButton accessibilityLabel={t("common.paste")} onPress={() => void paste()}>
              {t("common.paste")}
            </TextFieldButton>
          </TextField>
          {hint ? (
            <Text size="md" muted>
              {hint}
            </Text>
          ) : null}
          {/* An invoice is paid once and never saved, so it takes no name. */}
          {mode === "nuri" || formKind !== "invoice" ? (
            <TextField
              value={name}
              onChangeText={setName}
              autoCapitalize="words"
              placeholder={t(`${K}.formNameOptional`)}
              accessibilityLabel={t(`${K}.formName`)}
            >
              <TextFieldLabel>{t(`${K}.formName`)}</TextFieldLabel>
            </TextField>
          ) : null}
        </View>
      </Scroll>
      <AppFooter>
        <Button
          size="lg"
          variant="solid"
          accent="lilac"
          disabled={
            resolving || (mode === "nuri" ? parsed?.kind !== "nuri-user" : formKind === null)
          }
          onPress={continueForm}
          accessibilityLabel={t("screen.WalletSendStablecoinModal.ctaNext")}
        >
          <ButtonText>
            {resolving
              ? t("screen.WalletSendStablecoinModal.loadingLabel")
              : t("screen.WalletSendStablecoinModal.ctaNext")}
          </ButtonText>
        </Button>
      </AppFooter>
    </>
  );

  // Bank and card are paid from Visa & Banking: until it can pay out, the
  // rows say why they cannot be picked. Nuri is the solid dark disc, every
  // other kind its plain glyph on the soft disc, More the outline one.
  const bankHint = bankReady ? null : t(`${K}.needsBanking`);
  type NewItem = {
    key: NewKind;
    icon: IconName;
    variant: "solid" | "soft" | "outline";
    label: string;
    sublabel: string;
    disabled?: boolean;
  };
  const kindItem: Record<NewRecipientKind, NewItem> = {
    nuri: {
      key: "nuri",
      icon: "nuri",
      variant: "solid",
      label: t(`${K}.typeNuri`),
      sublabel: t(`${K}.typeNuriHint`),
    },
    bank: {
      key: "bank",
      icon: "bank",
      variant: "soft",
      label: t(`${K}.typeBank`),
      sublabel: bankHint ?? t(`${K}.typeBankHint`),
      disabled: !bankReady,
    },
    bitcoin: {
      key: "bitcoin",
      icon: "bitcoin",
      variant: "soft",
      label: t(`${K}.typeBitcoin`),
      sublabel: t(`${K}.typeBitcoinHint`),
    },
    card: {
      key: "card",
      icon: "card",
      variant: "soft",
      label: t(`${K}.typeCard`),
      sublabel: bankHint ?? t(`${K}.typeCardHint`),
      disabled: !bankReady,
    },
    mobile: {
      key: "mobile",
      icon: "phone",
      variant: "soft",
      label: t(`${K}.typeMobile`),
      sublabel: t(`${K}.typeMobileHint`),
    },
  };
  // The types picked most recently on top, the rest behind More (#1874). More
  // names what it holds, so its hint follows the order.
  const kindOrder = orderNewRecipientKinds(recentKinds);
  const hiddenLabels = kindOrder.more.map((kind) => kindItem[kind].label);
  const moreHint =
    hiddenLabels.length > 1
      ? t(`${K}.typeMoreHint`, {
          rest: hiddenLabels.slice(0, -1).join(", "),
          last: hiddenLabels[hiddenLabels.length - 1],
        })
      : (hiddenLabels[0] ?? "");
  const newItems: NewItem[] = [
    ...kindOrder.top.map((kind) => kindItem[kind]),
    ...(moreOpen
      ? kindOrder.more.map((kind) => kindItem[kind])
      : kindOrder.more.length
        ? [
            {
              key: "more" as const,
              icon: "chevron-down" as const,
              variant: "outline" as const,
              label: t(`${K}.typeMore`),
              sublabel: moreHint,
            },
          ]
        : []),
  ];
  const closeNew = () => {
    setNewOpen(false);
    setMoreOpen(false);
  };

  return (
    <>
      <DsSheetHost visible={visible} onClose={onClose} mode="full">
        {mode === "front" ? front : mode === "search" ? searchPage : formPage}
      </DsSheetHost>
      <DsSheetHost visible={visible && newOpen} onClose={closeNew} mode="sheet">
        <Header chrome="transparent">
          <Topbar surface="transparent" layout="fluid">
            <TopbarTitle>{t(`${K}.newRecipient`)}</TopbarTitle>
            <TopbarTrailing>
              <IconButton
                icon="cross"
                variant="soft"
                accessibilityLabel={t("common.close")}
                onPress={closeNew}
              />
            </TopbarTrailing>
          </Topbar>
        </Header>
        <Scroll safeAreaBottom>
          <View direction="column" align="stretch" paddingBottom="lg">
            <List>
              {newItems.map((item) => (
                <ListAction
                  key={item.key}
                  accessibilityLabel={`${item.label}, ${item.sublabel}`}
                  disabled={item.disabled}
                  onPress={() => pickNewKind(item.key)}
                >
                  <ListActionLeadingAvatar
                    name={item.icon}
                    variant={item.variant}
                    {...(item.variant === "solid" ? { accent: "neutral" as const } : {})}
                  />
                  <ListActionText>{item.label}</ListActionText>
                  <ListActionTextMuted>{item.sublabel}</ListActionTextMuted>
                  {/* More grows the list in place: it opens nothing. */}
                  {item.disabled || item.key === "more" ? null : (
                    <ListActionTrailIcon name="chevron-right" />
                  )}
                </ListAction>
              ))}
            </List>
          </View>
        </Scroll>
      </DsSheetHost>
      <PayoutAbroadSheet
        visible={visible && abroadOpen}
        payWith="bitcoin"
        onClose={() => setAbroadOpen(false)}
        bankRails={bankRails}
        onBankRail={
          onBankRail
            ? (rail) => {
                setAbroadOpen(false);
                onBankRail(rail);
              }
            : undefined
        }
        onDone={(payout) => {
          setAbroadOpen(false);
          finish({ destinations: [], person: null, payout });
        }}
      />
    </>
  );
}
