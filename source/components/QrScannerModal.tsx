// @screen app.qr-scanner
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, View as RNView } from "react-native";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import * as Clipboard from "expo-clipboard";

import {
  Button,
  ButtonText,
  Header,
  IconButton,
  NuriScope,
  Text,
  Topbar,
  TopbarTrailing,
  View,
} from "@ds";

import DsSheetHost from "./DsSheetHost";
import QrUploadButton from "./QrUploadButton";
import { createScanHold, SCAN_STAYS_OPEN } from "./qrScanHold";
import type { QrScannerProps } from "../types/debug";
import { extractAddressFromQR, parseQr } from "../lib/qr";
import { pastePrefill } from "../lib/qr/pastePrefill";
import { t } from "../lib/i18n";
import AppFooter from "./AppFooter";

type Props = QrScannerProps;

/** How long the camera stays held after the caller's sheet over it closed. */
const RESUME_AFTER_SHEET_MS = 1500;

const QrScannerModal: React.FC<Props> = ({
  visible,
  onClose,
  onResult,
  onUnknown,
  acceptTypes,
  onParsedResult,
  title,
  pasteLabel,
  onManualEntry,
  paused = false,
}) => {
  const [permission, requestPermission] = useCameraPermissions();
  const [mismatchMessage, setMismatchMessage] = useState<string | null>(null);
  const permissionRequestedRef = useRef(false);
  const holdRef = useRef<ReturnType<typeof createScanHold> | null>(null);
  holdRef.current ??= createScanHold(setMismatchMessage);
  const hold = holdRef.current;

  const resolvedTitle = title ?? t("screen.QrScannerModal.title");
  const resolvedPasteLabel = pasteLabel ?? t("screen.QrScannerModal.pasteLabel");

  const [topHeight, setTopHeight] = useState(0);
  // The open area above the card: the viewfinder is the largest square that
  // fits it inside the board's side insets.
  const [finderArea, setFinderArea] = useState({ width: 0, height: 0 });
  const finderSide = Math.max(
    0,
    Math.min(finderArea.width - 2 * FINDER_INSET, finderArea.height - FINDER_RADIUS),
  );

  // Opening the sheet starts the camera free, with no message. Closing keeps
  // it held: the camera stays mounted through the exit animation and must not
  // read the same code again.
  // Each opening is its own session: an answer the caller gives after the
  // scanner closed (or reopened) belongs to a scan that is over.
  const sessionRef = useRef(0);
  useEffect(() => {
    sessionRef.current += 1;
    if (visible) hold.reset();
    else hold.close();
    return () => hold.close();
  }, [visible, hold]);

  // The caller's sheet over the scanner: nothing is read under it, and the
  // camera is free again once it is gone (the code that opened it kept the hold).
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const wasPausedRef = useRef(false);
  useEffect(() => {
    if (paused) {
      wasPausedRef.current = true;
      return;
    }
    if (!wasPausedRef.current) return;
    wasPausedRef.current = false;
    if (!visible) return;
    // A moment first: the code just dismissed is usually still in view.
    const id = setTimeout(() => hold.release(), RESUME_AFTER_SHEET_MS);
    return () => clearTimeout(id);
  }, [paused, visible, hold]);

  useEffect(() => {
    if (!visible) {
      permissionRequestedRef.current = false;
      return;
    }
    if (!permission) return;
    if (!permission.granted && permission.canAskAgain && !permissionRequestedRef.current) {
      permissionRequestedRef.current = true;
      void requestPermission();
    }
  }, [visible, permission, requestPermission]);

  const showTransientMessage = hold.flash;

  const handleInput = useCallback(
    async (raw: string, source: "scan" | "paste" | "upload") => {
      // A rejected scan or upload blames the QR. A rejected paste falls back to manual
      // entry when the caller supports it, carrying the pasted text into the
      // recipient field (a Nuri username is not a code, #1705), otherwise it
      // blames the clipboard.
      const rejectPaste = () => {
        if (onManualEntry) {
          onManualEntry(pastePrefill(raw));
        } else {
          showTransientMessage(t("screen.QrScannerModal.pasteInvalid"));
        }
      };
      const rejectMessage = t("common.invalidQrTryAgain");
      const value = extractAddressFromQR(raw);
      if (!value) {
        console.log("[QrScannerModal] Input not recognized: no data found");
        if (source === "paste") {
          rejectPaste();
        } else if (source === "upload") {
          showTransientMessage(rejectMessage);
        } else {
          hold.release();
        }
        return;
      }

      if (!acceptTypes) {
        onResult(value);
        onClose();
        return;
      }

      const parsed = parseQr(value);
      if (parsed.type === "unknown") {
        // Give the caller one shot at raw formats parseQr does not model
        // (chain-prefixed URIs, bare base58) before the invalid toast.
        const session = sessionRef.current;
        const refused = onUnknown ? await onUnknown(value) : "unrecognized";
        if (sessionRef.current !== session) return;
        if (refused === SCAN_STAYS_OPEN) return;
        if (onUnknown && refused == null) {
          onClose();
          return;
        }
        console.log("[QrScannerModal] Rejected: unrecognized format", { raw: value.slice(0, 60) });
        if (source === "paste") {
          rejectPaste();
        } else {
          showTransientMessage(rejectMessage);
        }
        return;
      }

      if (!acceptTypes.includes(parsed.type)) {
        console.log("[QrScannerModal] Rejected: type not accepted", {
          type: parsed.type,
          acceptTypes,
        });
        if (source === "paste") {
          rejectPaste();
        } else {
          showTransientMessage(rejectMessage);
        }
        return;
      }

      if (onParsedResult) {
        const session = sessionRef.current;
        const errorMsg = await onParsedResult(parsed);
        if (sessionRef.current !== session) return;
        if (errorMsg === SCAN_STAYS_OPEN) return;
        if (errorMsg) {
          console.log("[QrScannerModal] Rejected by caller", {
            type: parsed.type,
            reason: errorMsg,
          });
          if (source === "paste") {
            rejectPaste();
          } else {
            // The caller says why (e.g. "add the network in front").
            showTransientMessage(errorMsg);
          }
          return;
        }
        onClose();
      } else {
        onResult(value);
        onClose();
      }
    },
    [
      acceptTypes,
      onResult,
      onParsedResult,
      onUnknown,
      onClose,
      showTransientMessage,
      onManualEntry,
      hold,
    ],
  );

  const handleBarcode = useCallback(
    (res: BarcodeScanningResult) => {
      if (pausedRef.current || !hold.take()) return;
      void handleInput(String(res.data ?? ""), "scan").catch(() => {
        showTransientMessage(t("common.invalidQrTryAgain"));
      });
    },
    [hold, handleInput, showTransientMessage],
  );

  const onPaste = useCallback(async () => {
    // One explicit Paste carries the copied recipient through, on web too
    // (#1705): the recipient field's own Paste reads the same clipboard, so
    // reading here costs no extra OS callout and saves the second tap. When
    // the clipboard is refused, unavailable or empty, the recipient field
    // opens for typing (or the scanner says the clipboard is empty).
    let text: string;
    try {
      text = await Clipboard.getStringAsync();
    } catch {
      console.log("[QrScannerModal] Clipboard unavailable");
      if (onManualEntry) {
        onManualEntry();
      } else {
        showTransientMessage(t("screen.QrScannerModal.clipboardEmpty"));
      }
      return;
    }
    if (!text?.trim()) {
      console.log("[QrScannerModal] Clipboard empty");
      if (onManualEntry) {
        onManualEntry();
      } else {
        showTransientMessage(t("screen.QrScannerModal.clipboardEmpty"));
      }
      return;
    }
    try {
      await handleInput(text.trim(), "paste");
    } catch {
      showTransientMessage(t("common.invalidQrTryAgain"));
    }
  }, [handleInput, showTransientMessage, onManualEntry]);

  const onUploadDecoded = useCallback(
    (data: string | null, token: number) => {
      // Only the upload still pending counts: a late photo from an earlier
      // upload, or from before the sheet closed, is dropped.
      if (!hold.uploadDone(token)) {
        console.log("[QrScannerModal] Dropped a stale upload result");
        return;
      }
      if (!data) {
        console.log("[QrScannerModal] No QR code in uploaded image");
        showTransientMessage(t("screen.QrScannerModal.noQrInImage"));
        return;
      }
      void handleInput(data, "upload").catch(() => {
        showTransientMessage(t("common.invalidQrTryAgain"));
      });
    },
    [hold, handleInput, showTransientMessage],
  );

  const cameraGranted = Boolean(permission?.granted);

  // The sheet works without camera access: the camera area stays dark with the
  // permission status inside, and Paste and Upload keep working.
  const renderCameraArea = () => {
    if (cameraGranted) {
      // Structural: the camera shows, and reads, only inside the rounded
      // square (send.html "send · scanner"); everything around it is the dark
      // canvas. A DS box models no clipping and no measured side.
      return finderSide > 0 ? (
        <RNView style={styles.finderWrap}>
          <RNView style={[styles.finder, { width: finderSide, height: finderSide }]}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              onBarcodeScanned={handleBarcode}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            />
          </RNView>
        </RNView>
      ) : null;
    }
    return (
      <NuriScope mode="dark">
        <View direction="column" align="center" justify="center" gap="lg" fill="grow" paddingX="xl">
          <Text size="md" muted align="center">
            {!permission
              ? t("screen.QrScannerModal.preparingCamera")
              : permission.canAskAgain
                ? t("screen.QrScannerModal.permissionNeeded")
                : t("screen.QrScannerModal.permissionDenied")}
          </Text>
          {permission ? (
            permission.canAskAgain ? (
              <Button
                size="lg"
                variant="soft"
                onPress={() => {
                  void requestPermission();
                }}
              >
                <ButtonText>{t("screen.QrScannerModal.allowCamera")}</ButtonText>
              </Button>
            ) : (
              <Button size="lg" variant="soft" onPress={() => Linking.openSettings()}>
                <ButtonText>{t("screen.QrScannerModal.openSettings")}</ButtonText>
              </Button>
            )
          ) : null}
        </View>
      </NuriScope>
    );
  };

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <RNView style={styles.root}>
        {/* Structural: the dark canvas sits behind the header and the open
            area, reaching far enough under the card for its rounded corners to
            show it. A DS box models no absolute layer or measurement. */}
        <RNView style={[styles.cameraLayer, { height: topHeight + CARD_CORNER }]}>
          <NuriScope mode="dark">
            <View chrome="canvas" fill="grow" />
          </NuriScope>
        </RNView>

        <RNView
          style={styles.top}
          onLayout={(event) => {
            const next = Math.round(event.nativeEvent.layout.height);
            setTopHeight((current) => (current === next ? current : next));
          }}
        >
          <Header safeAreaTop chrome="transparent">
            <Topbar surface="transparent">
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

          <RNView
            style={styles.cameraArea}
            onLayout={(event) => {
              const { width, height } = event.nativeEvent.layout;
              setFinderArea((current) =>
                current.width === width && current.height === height ? current : { width, height },
              );
            }}
          >
            {renderCameraArea()}
          </RNView>
        </RNView>

        {/* Structural: the card takes the bottom 40% of the page (the camera
            the top 60%), with the buttons pinned to its bottom. A DS box
            models no flex ratio. */}
        <RNView style={styles.bottom}>
          <View
            chrome="canvas"
            radiusTop="lg"
            direction="column"
            align="stretch"
            gap="sm"
            paddingX="lg"
            paddingTop="xl"
            fill="grow"
          >
            <Text size="lg" emphasis>
              {resolvedTitle}
            </Text>
            <Text size="md" muted>
              {t("screen.QrScannerModal.subtitle")}
            </Text>
            {/* Always mounted, one line: the card keeps its height with or
              without a message, so showing one never moves the buttons. */}
            <Text size="md" emphasis flow="truncate" lines={1}>
              {mismatchMessage ?? "\u00A0"}
            </Text>
          </View>

          <AppFooter canvas>
            {/* Paste and Upload are the only actions: the scanner accepts what it
              can act on, and anything typed by hand belongs on the rail's own
              send screen, which knows the currency. */}
            <View direction="row" distribute="even" gap="sm">
              <Button
                size="lg"
                variant="soft"
                onPress={() => {
                  void onPaste();
                }}
                accessibilityLabel={resolvedPasteLabel}
              >
                <ButtonText>{resolvedPasteLabel}</ButtonText>
              </Button>
              <QrUploadButton
                label={t("screen.QrScannerModal.uploadLabel")}
                onOpen={hold.uploadOpen}
                onCancel={hold.uploadCancel}
                onDecoded={onUploadDecoded}
              />
            </View>
          </AppFooter>
        </RNView>
      </RNView>
    </DsSheetHost>
  );
};

// The card's radiusTop="lg" (18 px): how far the dark canvas reaches under it.
const CARD_CORNER = 18;
// The viewfinder of send.html's scanner board: DS space xl + lg (24 + 18) from
// each side, corners radius lg.
const FINDER_INSET = 42;
const FINDER_RADIUS = 18;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  cameraLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  top: {
    flex: 3,
    minHeight: 0,
  },
  bottom: {
    flex: 2,
    minHeight: 0,
  },
  cameraArea: {
    flex: 1,
    minHeight: 0,
  },
  finderWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  finder: {
    borderRadius: FINDER_RADIUS,
    overflow: "hidden",
  },
});

export default QrScannerModal;
