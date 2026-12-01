# Flizy contracts

DEX (Uniswap V2 port + FlizyFeeRouter) is live on GIWA Sepolia. Addresses:
`deployments/giwa-sepolia.json`.

`src/dex/FlizyToken.sol` backs IZY and MAKI: fixed supply minted once, no owner, no mint,
no fee. `src/dex/FlizyTestUSD.sol` backs tUSD the same way, with 6 decimals.
`script/DeployListings.s.sol` deployed IZY and MAKI and seeded the DCAT, IZY and MAKI
WETH pools; `script/DeployTestUSD.s.sol` deployed tUSD and seeded its pool. All are recorded
under `listings`.

`src/pay/FlizyPaymentReceiver.sol` lets an outside wallet pay a Flizy account's pay link
(and pays checkouts created before the checkout receiver): it forwards every payment to the
payee in the same transaction, keeps nothing and has no owner.

`src/pay/FlizyCheckoutReceiver.sol` pays Flizy Pay API checkouts. Each payment carries a
quote Flizy's server signs (EIP-712, `web/lib/checkoutQuote.ts`): the platform gets the amount
less the fee and the treasury gets the fee, in one transaction. No owner, no storage; the quote
signer and treasury are fixed at deploy, and a fee is at most a tenth of a payment. Deployed with
`script/DeployCheckoutReceiver.s.sol` and recorded under `checkoutReceiver`.
`FlizyCheckoutReceiverServerVectorTest` checks a signature made by the server code against
the contract at its deployed address.

It builds on OpenZeppelin Contracts v5.1.0 (`EIP712`, `ECDSA`, `SafeERC20`). `lib/` is not
tracked, so install it once after cloning, next to forge-std:

```
forge install --no-git OpenZeppelin/openzeppelin-contracts@v5.1.0
```

The marketplace, drop and collection factory are deployed and verified, and paused in the
app (`FEATURE_NFT_MARKET`, `FEATURE_NFT_MINT`).

Test NFT collection (identity send only): `deployments/giwa-sepolia-nfts.json`.
Ticker `giwaforge`, cap 500, address `0xa613FcF6FE09442391b07F87b82c24a539bCCB2A`.
Public claim is one NFT per wallet (`claim` / chat `mint 1 giwaforge`, refused while minting
is paused). Owner `claimTo` fronts gas when the user has no ETH. Not the collections studio.

`FlizyWallet.sol` / `FlizyWalletFactory.sol` are scaffold. **Do not extend.
Do not deploy for users.** Live user wallets are MetaMask delegation-framework smart
accounts (HybridDeleGator, `deployments/giwa-sepolia-delegation.json`), still owned by a
key Flizy derives.

## Tooling

Foundry (Solidity). Do not implement mainnet custody in the bot as "hack-proof" EOAs.
