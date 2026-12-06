// Privy: Telegram login + Solana embedded wallet. The server builds sponsored transactions,
// this wallet only signs them — the user never needs SOL and keys never leave Privy.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { useWallets, useSignTransaction, useExportWallet } from "@privy-io/react-auth/solana";
import { b64ToBytes, bytesToB64, fetchPortfolio, setDisplayName, txSend, type Portfolio } from "./api";

export const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || "cmx6raj85024n0iiftdv8oshe";

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["telegram"],
        appearance: { theme: "dark", accentColor: "#F2B544", walletChainType: "solana-only", showWalletLoginFirst: false },
        embeddedWallets: { solana: { createOnLogin: "all-users" }, ethereum: { createOnLogin: "off" }, showWalletUIs: false },
      }}
    >
      {children}
    </PrivyProvider>
  );
}

export function useGG() {
  const { ready, authenticated, login, logout, user } = usePrivy();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { exportWallet } = useExportWallet();
  const wallet = wallets[0];
  const address = wallet?.address ?? null;
  const [pf, setPf] = useState<Portfolio | null>(null);

  const refresh = useCallback(async () => {
    if (!address) return setPf(null);
    try { setPf(await fetchPortfolio(address)); } catch { /* keep last */ }
  }, [address]);

  useEffect(() => {
    refresh();
    if (!address) return;
    const id = setInterval(refresh, 15_000);
    return () => clearInterval(id);
  }, [address, refresh]);

  /** Sign a server-built (sponsor-signed) transaction with the user's wallet and submit it. */
  const signAndSend = useCallback(async (b64: string) => {
    if (!wallet) throw new Error("wallet not ready");
    const { signedTransaction } = await signTransaction({ transaction: b64ToBytes(b64), wallet, chain: "solana:devnet" });
    const r = await txSend(bytesToB64(signedTransaction));
    setTimeout(refresh, 2500);
    return r.signature;
  }, [wallet, signTransaction, refresh]);

  const tgName = user?.telegram?.username ? `@${user.telegram.username}` : user?.telegram?.firstName ?? null;
  useEffect(() => { setDisplayName(tgName); }, [tgName]);
  return { ready, authenticated, login, logout, address, pf, refresh, signAndSend, tgName, exportWallet: () => address && exportWallet({ address }) };
}
export type GG = ReturnType<typeof useGG>;
