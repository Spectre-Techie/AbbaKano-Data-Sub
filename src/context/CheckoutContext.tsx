import React, { createContext, useContext, useState, useCallback } from 'react';
import { TransactionRecord, TransactionType } from '@/constants/mockData';
import { TelcoNetworkId } from '@/constants/telco';
import { ApiError, createIdempotencyKey } from '@/lib/api';
import { supabase, extractFunctionError } from '@/lib/supabase';
import { useApp } from './AppContext';
import { authenticateBiometric, getBiometricTransactionPin, clearBiometricTransactionPin } from '@/services/biometricService';
import { formatExactTimestamp, resolveDataBundleDetails } from '@/services/dataReceiptService';
import { invalidateDataPlansCache } from '@/services/dataService';

export interface CheckoutDraft {
  type: TransactionType;
  title: string;
  serviceName: string;
  network?: TelcoNetworkId | string;
  recipient: string;
  planName?: string;
  planId?: string;
  amount: number;
  fee: number;
  billerName?: string;
  units?: string;
  /** Backend-encoded plan token (from /vtu/plans or /vtu/service-plans) */
  planToken?: string;
  /** Meter / smartcard / decoder number for electricity & cable */
  meterNumber?: string;
  /** Electricity meter type (prepaid / postpaid) */
  meterType?: string;
  /** Unique idempotency key pinned to this specific checkout instance */
  idempotencyKey?: string;
  metadata?: Record<string, any>;
  onSuccess?: () => void;
}

interface CheckoutContextType {
  isSheetOpen: boolean;
  isPinModalOpen: boolean;
  isReceiptOpen: boolean;
  isProcessing: boolean;
  paymentSuccessCount: number;
  purchaseFailureCount: number;
  draft: CheckoutDraft | null;
  activeReceipt: TransactionRecord | null;
  purchaseError: string | null;
  startCheckout: (draft: CheckoutDraft) => void;
  closeSheet: () => void;
  proceedToPin: () => void;
  cancelPin: () => void;
  verifyPinAndExecute: (pin: string) => Promise<{ success: boolean; error?: string }>;
  verifyBiometricAndExecute: () => Promise<{ success: boolean; error?: string }>;
  closeReceipt: () => void;
  quickRepeatLast: () => void;
}

const CheckoutContext = createContext<CheckoutContextType | undefined>(undefined);

export const CheckoutProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { refreshData, setMainBalance } = useApp();
  const [draft, setDraft] = useState<CheckoutDraft | null>(null);
  const [paymentSuccessCount, setPaymentSuccessCount] = useState(0);
  const [purchaseFailureCount, setPurchaseFailureCount] = useState(0);
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const isExecutingRef = React.useRef(false);
  const [activeReceipt, setActiveReceipt] = useState<TransactionRecord | null>(null);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);

  const startCheckout = (newDraft: CheckoutDraft) => {
    const withIdempotency: CheckoutDraft = {
      ...newDraft,
      idempotencyKey: newDraft.idempotencyKey || createIdempotencyKey(),
    };
    setDraft(withIdempotency);
    setPurchaseError(null);
    setIsProcessing(false);
    isExecutingRef.current = false;
    setIsSheetOpen(true);
    setIsPinModalOpen(false);
    setIsReceiptOpen(false);
  };

  const closeSheet = () => {
    if (isExecutingRef.current) return;
    setIsSheetOpen(false);
  };

  const proceedToPin = () => {
    setIsSheetOpen(false);
    setIsPinModalOpen(true);
  };

  const cancelPin = () => {
    if (isExecutingRef.current) return; // Disallow cancelling while transaction in-flight
    setIsPinModalOpen(false);
  };

  const verifyPinAndExecute = useCallback(async (pin: string): Promise<{ success: boolean; error?: string }> => {
    if (!draft || pin.length !== 4) return { success: false, error: 'Enter a valid 4-digit PIN.' };
    if (isExecutingRef.current) return { success: false, error: 'Transaction is already being processed.' };

    isExecutingRef.current = true;
    setIsProcessing(true);
    setPurchaseError(null);

    try {
      const typeToFunction: Record<TransactionType, string> = {
        DATA: 'data-purchase',
        AIRTIME: 'purchase-airtime',
        ELECTRICITY: 'electricity-purchase',
        CABLE_TV: 'cable-purchase',
        EDUCATION: 'education-purchase',
        FUND_WALLET: 'data-purchase',
      };

      const functionName = typeToFunction[draft.type];
      if (!functionName || draft.type === 'FUND_WALLET') {
        throw new Error('Unsupported transaction type.');
      }

      const idempotencyKey = draft.idempotencyKey || createIdempotencyKey();

      // Build the body based on transaction type
      const body: Record<string, unknown> = {
        pin,
        phone: draft.recipient,
        amount: draft.amount,
        network: draft.network?.toUpperCase(),
        idempotencyKey,
        selectionToken: draft.planToken,
      };

      if (draft.planToken) body.planToken = draft.planToken;
      if (draft.meterNumber && draft.type === 'ELECTRICITY') body.meterNumber = draft.meterNumber;
      if (draft.meterNumber && draft.type === 'CABLE_TV') body.smartcardNumber = draft.meterNumber;
      if (draft.meterType) body.meterType = draft.meterType;
      if (draft.type === 'CABLE_TV' && draft.billerName) body.provider = draft.billerName;
      if (draft.type === 'ELECTRICITY' && draft.network) body.provider = draft.network;
      if (draft.type === 'EDUCATION') {
        body.selectionToken = draft.planToken;
        body.quantity = draft.metadata?.quantity || 1;
      }

      const { data: result, error } = await supabase.functions.invoke<{
        reference?: string;
        status?: string;
        token?: string;
        units?: string;
        message?: string;
        balance_kobo?: number;
        pins?: unknown;
        voucher?: any;
      }>(functionName, { body });

      if (error) {
        const readableMsg = await extractFunctionError(
          error,
          'Transaction could not be completed. Please check your PIN and wallet balance.',
        );
        throw new Error(readableMsg);
      }
      if (!result) {
        throw new Error('We could not confirm your purchase. Please check your transaction history.');
      }

      const txStatusMap: Record<string, 'SUCCESSFUL' | 'PENDING' | 'FAILED'> = {
        success: 'SUCCESSFUL',
        pending: 'PENDING',
        failed: 'FAILED',
      };

      const normalizedStatus = (result.status || 'success').toLowerCase();
      if (normalizedStatus === 'failed') {
        throw new Error(result.message || 'Transaction failed. Please try again.');
      }

      const isSuccess = normalizedStatus === 'success';
      let token = result.token || (result as any).voucher?.pin;
      let serialNumber = (result as any).voucher?.serialNumber;
      if (result.pins) {
        if (typeof result.pins === 'string') {
          token = result.pins;
        } else if (Array.isArray(result.pins) && result.pins.length > 0) {
          const first = result.pins[0];
          if (typeof first === 'string') {
            token = first;
          } else if (first && typeof first === 'object') {
            token = String((first as any).pin || (first as any).pin_number || (first as any).pin_code || '');
            serialNumber = String((first as any).serial || (first as any).serial_number || '');
          }
        }
      }

      const exactTimestampStr = formatExactTimestamp(new Date());
      const dataDetails =
        draft.type === 'DATA'
          ? resolveDataBundleDetails({
              rawLabel: draft.planName || draft.metadata?.plan_label || draft.title,
              category: draft.metadata?.category,
              fallbackDuration: draft.metadata?.duration,
              network: draft.network ? String(draft.network) : undefined,
            })
          : null;

      const newTx: TransactionRecord = {
        id: result.reference || (result as any).voucher?.reference || `tx-${Date.now()}`,
        reference: result.reference || (result as any).voucher?.reference || `ABK-${Date.now()}`,
        type: draft.type,
        title: dataDetails ? `${dataDetails.network} ${dataDetails.headline}` : draft.title,
        description: dataDetails
          ? `${dataDetails.planDisplay} (${dataDetails.bundleType}) to ${draft.recipient}`
          : `${draft.serviceName} to ${draft.recipient}`,
        amount: draft.amount,
        fee: draft.fee,
        status: txStatusMap[result.status || 'success'] || 'SUCCESSFUL',
        date: exactTimestampStr,
        timestamp: Date.now(),
        network: draft.network,
        recipient: draft.recipient,
        planName: dataDetails?.planDisplay || draft.planName,
        bundleType: dataDetails?.bundleType,
        duration: dataDetails?.duration,
        billerName: draft.billerName,
        token,
        serialNumber,
        metadata: dataDetails
          ? {
              ...(draft.metadata || {}),
              plan_label: dataDetails.planDisplay,
              bundle_type: dataDetails.bundleType,
              duration: dataDetails.duration,
            }
          : ((result as any).voucher || draft.metadata),
        units: result.units
          ? (result.units.toLowerCase().includes('kwh') ? result.units : `${result.units} kWh`)
          : draft.units,
      };

      setActiveReceipt(newTx);
      setIsPinModalOpen(false);
      setIsReceiptOpen(true);
      setPaymentSuccessCount((prev) => prev + 1);

      // Instant UI balance update
      if (typeof result.balance_kobo === 'number') {
        setMainBalance(result.balance_kobo / 100);
      } else if (isSuccess) {
        setMainBalance((prev) => Math.max(0, prev - draft.amount));
      }

      // Refresh wallet balance & transactions in the background
      void refreshData();

      if (draft.onSuccess) {
        try { draft.onSuccess(); } catch {}
      }
      return { success: true };
    } catch (err: any) {
      let msg = 'Purchase failed. Please try again.';
      if (err instanceof ApiError) {
        msg = err.message;
      } else if (typeof err?.message === 'string' && err.message) {
        msg = err.message;
      } else {
        msg = await extractFunctionError(err, 'Purchase failed. Please verify your PIN and balance.');
      }
      setPurchaseError(msg);
      setPurchaseFailureCount((prev) => prev + 1);

      // Rotate idempotency key on definitive rejections so retries or plan switches never hit
      // a stale 409 "already failed" error, and invalidate stale data plan tokens.
      const lowerMsg = msg.toLowerCase();
      const isPendingAmbiguity =
        lowerMsg.includes('being checked') ||
        lowerMsg.includes('already being processed') ||
        lowerMsg.includes('finalized');
      if (!isPendingAmbiguity) {
        setDraft((curr) => (curr ? { ...curr, idempotencyKey: createIdempotencyKey() } : null));
      }
      if (draft?.type === 'DATA') {
        invalidateDataPlansCache(draft?.network ? String(draft.network) : undefined);
      }

      return { success: false, error: msg };
    } finally {
      isExecutingRef.current = false;
      setIsProcessing(false);
    }
  }, [draft, refreshData, setMainBalance]);

  const verifyBiometricAndExecute = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    if (isExecutingRef.current) return { success: false, error: 'Transaction is already being processed.' };
    try {
      await authenticateBiometric('Authorize this payment');
      const pin = await getBiometricTransactionPin();
      if (!pin) {
        const msg = 'Please enter your 4-digit transaction payment PIN on the keypad once to enable biometric checkout.';
        setPurchaseError(msg);
        return { success: false, error: msg };
      }
      const res = await verifyPinAndExecute(pin);
      if (!res.success) {
        const errLower = (res.error || '').toLowerCase();
        if (errLower.includes('pin') || errLower.includes('password') || errLower.includes('unauthorized')) {
          // Stored PIN was rejected by backend. Clear it immediately so stale PIN does not persist
          await clearBiometricTransactionPin();
          const cleanErr = 'Incorrect transaction PIN. Please enter your 4-digit PIN on the keypad to link fingerprint.';
          setPurchaseError(cleanErr);
          return { success: false, error: cleanErr };
        }
      }
      return res;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Biometric authorization was not completed.';
      setPurchaseError(msg);
      return { success: false, error: msg };
    }
  }, [verifyPinAndExecute]);

  const closeReceipt = () => {
    setIsReceiptOpen(false);
    setDraft(null);
    setPurchaseError(null);
  };

  const quickRepeatLast = () => {
    if (activeReceipt) {
      setIsReceiptOpen(false);
      startCheckout({
        type: activeReceipt.type,
        title: activeReceipt.title,
        serviceName: activeReceipt.title,
        network: activeReceipt.network,
        recipient: activeReceipt.recipient,
        planName: activeReceipt.planName,
        amount: activeReceipt.amount,
        fee: activeReceipt.fee,
        billerName: activeReceipt.billerName,
        metadata: activeReceipt.metadata,
      });
    }
  };

  return (
    <CheckoutContext.Provider
      value={{
        isSheetOpen,
        isPinModalOpen,
        isReceiptOpen,
        isProcessing,
        paymentSuccessCount,
        purchaseFailureCount,
        draft,
        activeReceipt,
        purchaseError,
        startCheckout,
        closeSheet,
        proceedToPin,
        cancelPin,
        verifyPinAndExecute,
        verifyBiometricAndExecute,
        closeReceipt,
        quickRepeatLast,
      }}
    >
      {children}
    </CheckoutContext.Provider>
  );
};

export function useCheckout() {
  const context = useContext(CheckoutContext);
  if (!context) throw new Error('useCheckout must be used within a CheckoutProvider');
  return context;
}
