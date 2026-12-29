import {
  StellarWalletsKit,
  WalletNetwork,
  FreighterModule,
  LobstrModule,
  xBullModule,
  HanaModule,
  AlbedoModule,
  HotWalletModule,
} from '@creit.tech/stellar-wallets-kit';

// Loaded with import() only when someone uses an extension wallet, so a
// quick-start user never downloads it.
//
// Hand-picked, not allowAllModules(): explicit about which wallets we
// support rather than automatically inheriting whatever the kit adds in a
// future version, including hardware-wallet adapters (Trezor/Ledger) that
// pull in a large, more security-sensitive dependency tree we have no use
// for. See the README for the concrete CVE this sidesteps.
let kit = null;
export function getKit() {
  if (!kit) {
    kit = new StellarWalletsKit({
      network: WalletNetwork.TESTNET,
      modules: [new FreighterModule(), new LobstrModule(), new xBullModule(), new HanaModule(), new AlbedoModule(), new HotWalletModule()],
    });
  }
  return kit;
}
