import { Button } from "@/components/common/Button";
import { StatusBadge } from "@/components/common/StatusBadge";
import { TransactionRecord } from "@/constants/mockData";
import { PaletteType, Rounded, Spacing } from "@/constants/theme";
import { useApp } from "@/context/AppContext";
import {
    DataReceiptCaptureView,
    DataReceiptViewHandle,
    downloadDataReceiptAsImage,
    getTransactionDataDetails,
    shareDataReceiptAsImage,
} from "@/services/dataReceiptService";
import { shareOrDownloadElectricityReceipt } from "@/services/receiptPdfService";
import {
    Ionicons,
    MaterialCommunityIcons,
    MaterialIcons,
} from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import React, { useMemo, useRef, useState } from "react";
import {
    Modal,
    Platform,
    Pressable,
    ScrollView,
    Share,
    StyleSheet,
    Text,
    View,
} from "react-native";

interface TransactionDetailModalProps {
  transaction: TransactionRecord | null;
  onClose: () => void;
}

function breakLongReference(value: unknown): string {
  if (value == null) return "";
  const str = String(value);
  return str.length > 18 ? str.replace(/(.{4})(?=.)/g, "$1\u200B") : str;
}

export const TransactionDetailModal: React.FC<TransactionDetailModalProps> = ({
  transaction,
  onClose,
}) => {
  const { theme: Palette, isDark } = useApp();
  const styles = useMemo(() => getStyles(Palette, isDark), [Palette, isDark]);
  const [copied, setCopied] = useState(false);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [imageActionBusy, setImageActionBusy] = useState<
    "share" | "download" | null
  >(null);
  const [receiptNotice, setReceiptNotice] = useState<string | null>(null);
  const dataReceiptRef = useRef<DataReceiptViewHandle | null>(null);

  if (!transaction) return null;

  const isCredit = transaction.type === "FUND_WALLET";
  const isDataBundle = transaction.type === "DATA";
  const dataDetails = isDataBundle
    ? getTransactionDataDetails(transaction)
    : null;
  const isElectricity =
    transaction.type === "ELECTRICITY" ||
    Boolean(transaction.token && transaction.token.length >= 16) ||
    Boolean(transaction.units) ||
    transaction.title?.toLowerCase().includes("electric");

  const handleCopyRef = async () => {
    if (transaction.reference != null) {
      await Clipboard.setStringAsync(String(transaction.reference));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleCopyToken = async () => {
    if (!transaction.token) return;
    await Clipboard.setStringAsync(transaction.token);
    setTokenCopied(true);
    setTimeout(() => setTokenCopied(false), 2000);
  };

  const handleShareReceipt = async () => {
    try {
      const summary =
        isDataBundle && dataDetails
          ? `--- ABBA KANO DATA RECEIPT ---\n` +
            `Network: ${dataDetails.network}\n` +
            `Data Plan: ${dataDetails.planDisplay}\n` +
            `Bundle Type: ${dataDetails.bundleType}\n` +
            `Duration: ${dataDetails.duration}\n` +
            `Beneficiary: ${transaction.recipient}\n` +
            `Reference: ${transaction.reference}\n` +
            `Date & Time: ${transaction.date}\n` +
            `Status: ${transaction.status}\n`
          : `--- ABBA KANO TRANSACTION RECEIPT ---\n` +
            `Service: ${transaction.title}\n` +
            `Beneficiary: ${transaction.recipient}\n` +
            `Amount: ₦${transaction.amount.toLocaleString()}\n` +
            `Reference: ${transaction.reference}\n` +
            `Date: ${transaction.date}\n` +
            `Status: ${transaction.status}\n` +
            (transaction.token ? `Prepaid Token: ${transaction.token}\n` : "") +
            (transaction.units ? `Units: ${transaction.units}\n` : "");
      await Share.share({
        message: summary,
        title: `Receipt ${transaction.reference}`,
      });
    } catch {}
  };

  return (
    <Modal
      visible={!!transaction}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        {isDataBundle && (
          <View
            pointerEvents="none"
            collapsable={false}
            style={{ position: "absolute", left: -2000, top: 0 }}
          >
            <DataReceiptCaptureView
              ref={dataReceiptRef}
              transaction={transaction}
            />
          </View>
        )}
        <View style={styles.container}>
          <View style={styles.headerRow}>
            <Text style={styles.modalTitle}>Transaction Audit Details</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons
                name="close"
                size={22}
                color={Palette.onSurfaceVariant}
              />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            {/* Amount / Bundle Banner */}
            <View style={styles.amountCard}>
              <Text style={styles.amountLabel}>
                {isDataBundle
                  ? `${dataDetails?.network || "DATA"} BUNDLE PURCHASED`
                  : "AMOUNT"}
              </Text>
              <Text
                style={[
                  styles.amountValue,
                  isDataBundle
                    ? { color: Palette.primaryLight, fontSize: 22 }
                    : isCredit
                      ? { color: Palette.tertiary }
                      : { color: Palette.onSurface },
                ]}
              >
                {isDataBundle && dataDetails
                  ? dataDetails.headline
                  : `${isCredit ? "+" : "-"}₦${transaction.amount.toLocaleString()}`}
              </Text>
              {isDataBundle && dataDetails && (
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    color: Palette.tertiary,
                    marginTop: 4,
                  }}
                >
                  {dataDetails.bundleType} • Validity: {dataDetails.duration}
                </Text>
              )}
              <View style={{ marginTop: 6 }}>
                <StatusBadge status={transaction.status} />
              </View>
            </View>

            {/* Token if available */}
            {transaction.token && (
              <View style={styles.tokenBox}>
                <View style={styles.tokenHeader}>
                  <MaterialCommunityIcons
                    name="lightning-bolt"
                    size={16}
                    color={isDark ? Palette.primaryLight : "#2563EB"}
                  />
                  <Text style={styles.tokenTitle}>PREPAID METER TOKEN</Text>
                </View>
                <View style={styles.tokenCodeBox}>
                  <Text style={styles.tokenCode} selectable>
                    {transaction.token}
                  </Text>
                </View>
                <View style={styles.tokenFooter}>
                  {transaction.units ? (
                    <Text style={styles.unitsText}>
                      Units: {transaction.units}
                    </Text>
                  ) : (
                    <View />
                  )}
                  <Pressable
                    style={({ pressed }) => [
                      styles.tokenCopyBtn,
                      pressed && { opacity: 0.8 },
                    ]}
                    onPress={handleCopyToken}
                  >
                    <Ionicons
                      name={tokenCopied ? "checkmark" : "copy-outline"}
                      size={13}
                      color={tokenCopied ? Palette.tertiary : "#FFFFFF"}
                    />
                    <Text style={styles.tokenCopyBtnText}>
                      {tokenCopied ? "Copied" : "Copy Token"}
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}

            {/* Details Table */}
            <View style={styles.table}>
              <View style={styles.row}>
                <Text style={styles.label}>Reference</Text>
                <Pressable style={styles.refBox} onPress={handleCopyRef}>
                  <Text style={styles.value}>
                    {breakLongReference(transaction.reference)}
                  </Text>
                  <Ionicons
                    name={copied ? "checkmark" : "copy-outline"}
                    size={14}
                    color={copied ? Palette.tertiary : Palette.onSurfaceMuted}
                  />
                </Pressable>
              </View>

              <View style={styles.divider} />

              {isDataBundle && dataDetails ? (
                <>
                  <View style={styles.row}>
                    <Text style={styles.label}>Data Plan</Text>
                    <Text style={styles.value}>{dataDetails.planDisplay}</Text>
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.row}>
                    <Text style={styles.label}>Bundle Type</Text>
                    <Text style={styles.value}>{dataDetails.bundleType}</Text>
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.row}>
                    <Text style={styles.label}>Duration</Text>
                    <Text style={[styles.value, { color: Palette.tertiary }]}>
                      {dataDetails.duration}
                    </Text>
                  </View>
                </>
              ) : (
                <View style={styles.row}>
                  <Text style={styles.label}>Service</Text>
                  <Text style={styles.value}>{transaction.title}</Text>
                </View>
              )}

              <View style={styles.divider} />

              <View style={styles.row}>
                <Text style={styles.label}>Recipient / Account</Text>
                <Text style={[styles.value, { color: Palette.primaryLight }]}>
                  {transaction.recipient}
                </Text>
              </View>

              <View style={styles.divider} />

              <View style={styles.row}>
                <Text style={styles.label}>Description</Text>
                <Text style={styles.value}>{transaction.description}</Text>
              </View>

              <View style={styles.divider} />

              <View style={styles.row}>
                <Text style={styles.label}>Date & Timestamp</Text>
                <Text style={styles.value}>{transaction.date}</Text>
              </View>
            </View>

            {receiptNotice && (
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "700",
                  color: Palette.tertiary,
                  textAlign: "center",
                  marginBottom: Spacing.two,
                }}
              >
                {receiptNotice}
              </Text>
            )}

            <View style={styles.actions}>
              {isDataBundle && (
                <>
                  <Button
                    title={
                      imageActionBusy === "share"
                        ? "Preparing Image..."
                        : "Share Image Receipt"
                    }
                    disabled={imageActionBusy !== null}
                    onPress={async () => {
                      try {
                        setImageActionBusy("share");
                        setReceiptNotice(null);
                        await shareDataReceiptAsImage(
                          dataReceiptRef,
                          transaction,
                        );
                      } catch (err: any) {
                        setReceiptNotice(
                          err?.message || "Could not share receipt image.",
                        );
                      } finally {
                        setImageActionBusy(null);
                      }
                    }}
                    variant="primary"
                    leftIcon={
                      <Ionicons
                        name="share-outline"
                        size={18}
                        color="#FFFFFF"
                      />
                    }
                    style={{ marginBottom: Spacing.two }}
                  />

                  <Button
                    title={
                      imageActionBusy === "download"
                        ? "Saving Image..."
                        : "Download Image Receipt"
                    }
                    disabled={imageActionBusy !== null}
                    onPress={async () => {
                      try {
                        setImageActionBusy("download");
                        setReceiptNotice(null);
                        const res = await downloadDataReceiptAsImage(
                          dataReceiptRef,
                          transaction,
                        );
                        if (res.saved && res.message) {
                          setReceiptNotice(res.message);
                        }
                      } catch (err: any) {
                        setReceiptNotice(
                          err?.message || "Could not save receipt image.",
                        );
                      } finally {
                        setImageActionBusy(null);
                      }
                    }}
                    variant="secondary"
                    leftIcon={
                      <MaterialIcons
                        name="file-download"
                        size={18}
                        color={Palette.onSurface}
                      />
                    }
                    style={{ marginBottom: Spacing.two }}
                  />
                </>
              )}

              {isElectricity && (
                <Button
                  title="Download Receipt (PDF)"
                  onPress={() => shareOrDownloadElectricityReceipt(transaction)}
                  variant="primary"
                  leftIcon={
                    <MaterialIcons name="download" size={18} color="#FFFFFF" />
                  }
                  style={{ marginBottom: Spacing.two }}
                />
              )}

              {!isDataBundle && (
                <Button
                  title="Share Receipt"
                  onPress={handleShareReceipt}
                  variant={isElectricity ? "secondary" : "primary"}
                  leftIcon={
                    <Ionicons
                      name="share-outline"
                      size={18}
                      color={isElectricity ? Palette.onSurface : "#FFFFFF"}
                    />
                  }
                  style={{ marginBottom: Spacing.two }}
                />
              )}

              <Button
                title="Report Dispute / Query"
                onPress={() =>
                  alert(`Support ticket initiated for ${transaction.reference}`)
                }
                variant="secondary"
                leftIcon={
                  <Ionicons
                    name="chatbubble-ellipses-outline"
                    size={18}
                    color={Palette.onSurface}
                  />
                }
              />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const getStyles = (Palette: PaletteType, isDark: boolean) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: "rgba(0, 0, 0, 0.8)",
      justifyContent: "flex-end",
    },
    container: {
      backgroundColor: Palette.surface,
      borderTopLeftRadius: Rounded.xxl,
      borderTopRightRadius: Rounded.xxl,
      padding: Spacing.four,
      maxHeight: "85%",
      borderWidth: 1,
      borderColor: Palette.borderHigh,
    },
    headerRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: Spacing.four,
    },
    modalTitle: {
      fontSize: 17,
      fontWeight: "700",
      color: Palette.onSurface,
    },
    amountCard: {
      alignItems: "center",
      backgroundColor: Palette.surfaceLow,
      borderRadius: Rounded.lg,
      padding: Spacing.three,
      marginBottom: Spacing.four,
    },
    amountLabel: {
      fontSize: 10,
      fontWeight: "700",
      color: Palette.onSurfaceMuted,
      letterSpacing: 1,
    },
    amountValue: {
      fontSize: 28,
      fontWeight: "800",
      marginTop: 2,
      fontVariant: ["tabular-nums"],
    },
    tokenBox: {
      backgroundColor: isDark ? "rgba(37, 99, 235, 0.15)" : "#EFF6FF",
      borderRadius: Rounded.lg,
      padding: Spacing.three,
      marginBottom: Spacing.four,
      borderWidth: 1.5,
      borderColor: isDark ? "rgba(147, 197, 253, 0.3)" : "#BFDBFE",
    },
    tokenHeader: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      marginBottom: 6,
    },
    tokenTitle: {
      fontSize: 11,
      fontWeight: "800",
      color: isDark ? Palette.primaryLight : "#1D4ED8",
      letterSpacing: 0.8,
    },
    tokenCodeBox: {
      backgroundColor: isDark ? "rgba(15, 19, 28, 0.75)" : "#FFFFFF",
      borderRadius: Rounded.md,
      paddingVertical: 10,
      paddingHorizontal: 12,
      marginVertical: 4,
      borderWidth: 1,
      borderColor: isDark ? "rgba(255, 255, 255, 0.12)" : "#DBEAFE",
      alignItems: "center",
    },
    tokenCode: {
      fontSize: 18,
      fontWeight: "800",
      color: isDark ? "#FFFFFF" : "#0F172A",
      letterSpacing: 1.5,
      fontVariant: ["tabular-nums"],
      fontFamily: Platform.select({ ios: "Courier", default: "monospace" }),
    },
    tokenFooter: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: 6,
    },
    unitsText: {
      fontSize: 12,
      color: isDark ? Palette.onSurfaceVariant : "#334155",
      fontWeight: "700",
    },
    tokenCopyBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: isDark ? Palette.primary : "#2563EB",
      paddingHorizontal: Spacing.two,
      paddingVertical: 6,
      borderRadius: Rounded.sm,
    },
    tokenCopyBtnText: {
      fontSize: 11,
      fontWeight: "700",
      color: "#FFFFFF",
    },
    table: {
      backgroundColor: Palette.surfaceLow,
      borderRadius: Rounded.lg,
      padding: Spacing.three,
      marginBottom: Spacing.four,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingVertical: 6,
    },
    label: {
      fontSize: 12,
      color: Palette.onSurfaceMuted,
    },
    value: {
      fontSize: 12,
      fontWeight: "600",
      color: Palette.onSurface,
      flex: 1,
      minWidth: 0,
      flexShrink: 1,
      maxWidth: "100%",
      textAlign: "right",
      flexWrap: "wrap",
    },
    refBox: {
      flex: 1,
      minWidth: 0,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
    },
    divider: {
      height: 1,
      backgroundColor: Palette.border,
      marginVertical: 2,
    },
    actions: {
      paddingBottom: Spacing.four,
    },
  });
