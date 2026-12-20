/**
 * Submit a HybridDeleGator execute as an owner-signed PackedUserOperation.
 *
 * Deliberate mirror of lib/gatorExecute.js. The web bundle cannot import root
 * lib/, so the UserOp encoding exists twice. test/webGatorExecute.test.js pins
 * both sides to the same bytes.
 *
 * Ops pays the outer handleOps transaction (PRIVATE_KEY). The account owner
 * (HMAC EOA) signs the HybridDeleGator EIP-712 UserOp. No third-party bundler.
 */

import { ethers } from 'ethers';
import { deriveAgentWallet } from './agentWallet.ts';
import { topupConfig, topupWouldCover, topUpGasDeposit, type MerchantSponsor } from './gasTopup.ts';
import { assertDistinctKeys } from './keyRoles.ts';
import {
  predictGatorAddress,
  gatorProxyBytecode,
  gatorSalt,
  gatorAddresses,
} from './gatorAccount.ts';

const EXECUTE_IFACE = new ethers.Interface([
  'function execute((address target, uint256 value, bytes callData) _execution)',
]);
const FACTORY_IFACE = new ethers.Interface([
  'function deploy(bytes _bytecode, bytes32 _salt) returns (address addr_)',
]);
const EP_IFACE = new ethers.Interface([
  'function getNonce(address sender, uint192 key) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
  'function handleOps((address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature)[] ops, address payable beneficiary)',
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
  'error FailedOp(uint256 opIndex, string reason)',
  'error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)',
]);
/** Solidity's built-in revert payloads, for decoding a refused estimate. */
const REVERT_IFACE = new ethers.Interface(['error Error(string)', 'error Panic(uint256)']);

export const PACKED_USER_OP_TYPEHASH = ethers.keccak256(
  ethers.toUtf8Bytes(
    'PackedUserOperation(address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,address entryPoint)'
  )
);

type UserOp = {
  sender: string;
  nonce: bigint;
  initCode: string;
  callData: string;
  accountGasLimits: string;
  preVerificationGas: bigint;
  gasFees: string;
  paymasterAndData: string;
  signature: string;
};

/**
 * Did the UserOp itself succeed?
 *
 * handleOps only reverts when validation fails. When the inner call reverts,
 * EntryPoint catches it and emits UserOperationEvent with success=false while
 * the outer transaction still returns status 1. Reading receipt.status alone
 * reports a reverted send as a completed one.
 *
 * No event for our sender means the op never ran, which is also a failure.
 */
export function userOpSucceeded(
  receipt: { logs?: ReadonlyArray<{ address?: string; topics: ReadonlyArray<string>; data: string }> } | null,
  entryPoint: string,
  sender: string
): boolean {
  if (!receipt || !Array.isArray(receipt.logs)) return false;
  const ep = ethers.getAddress(entryPoint);
  const who = ethers.getAddress(sender);
  for (const log of receipt.logs) {
    if (!log || !log.address || ethers.getAddress(log.address) !== ep) continue;
    let parsed;
    try {
      parsed = EP_IFACE.parseLog({ topics: Array.from(log.topics), data: log.data });
    } catch {
      continue;
    }
    if (!parsed || parsed.name !== 'UserOperationEvent') continue;
    if (ethers.getAddress(parsed.args.sender) !== who) continue;
    return Boolean(parsed.args.success);
  }
  return false;
}

/**
 * Gas the UserOp declares. EntryPoint's required prefund is the sum of these
 * times maxFeePerGas. The reserve pre-checks (gatorGasReserveWei, before the
 * call exists) use the floor; executeGatorCall then checks the exact prefund
 * for the call gas it actually declares, and refuses (INSUFFICIENT_GAS_FUNDS)
 * rather than let a max-balance send fail validation.
 */
const GATOR_VERIFICATION_GAS = 1_000_000n;
const GATOR_PREVERIFICATION_GAS = 80_000n;

/**
 * Call gas is per call: the estimate of the gator's execute() plus 20%, never below
 * the floor (the old fixed value, so no existing flow gets less) and never
 * above the ceiling (refused, nothing sent). The ceiling is a code constant on
 * purpose: raising it is a reviewed change with a test, not a setting.
 */
export const GATOR_CALL_GAS_FLOOR = 500_000n;
export const GATOR_CALL_GAS_CEILING = 1_000_000n;
/** The floor. Reserve pre-checks run before the call exists and use it. */
const GATOR_CALL_GAS = GATOR_CALL_GAS_FLOOR;
export const GATOR_USEROP_GAS =
  GATOR_VERIFICATION_GAS + GATOR_CALL_GAS + GATOR_PREVERIFICATION_GAS;

/**
 * Call gas for an estimate: +20% rounded up, in integers, clamped up to the
 * floor. null when the buffered figure is above the ceiling.
 */
export function callGasFor(estimate: bigint): bigint | null {
  const buffered = (BigInt(estimate) * 12n + 9n) / 10n;
  if (buffered > GATOR_CALL_GAS_CEILING) return null;
  return buffered < GATOR_CALL_GAS_FLOOR ? GATOR_CALL_GAS_FLOOR : buffered;
}

/** Total gas a UserOp declares for a given call gas. */
export function userOpGasFor(callGas: bigint): bigint {
  return GATOR_VERIFICATION_GAS + BigInt(callGas) + GATOR_PREVERIFICATION_GAS;
}

/**
 * The exact prefund EntryPoint takes for this op, less the existing deposit.
 * No margin: this is checked with the fee the op is signed with, right
 * before it is sent.
 */
export function prefundRequiredWei(callGas: bigint, maxFeePerGas: bigint, depositWei: bigint): bigint {
  const required = userOpGasFor(callGas) * BigInt(maxFeePerGas);
  const have = BigInt(depositWei || 0n);
  return required > have ? required - have : 0n;
}

export type GatorErrorCode =
  | 'WOULD_REVERT'
  | 'ESTIMATE_UNAVAILABLE'
  | 'GAS_CEILING'
  | 'INSUFFICIENT_GAS_FUNDS'
  | 'HANDLEOPS_REJECTED'
  | 'RECORD_FAILED'
  | 'BROADCAST_REJECTED'
  | 'OUTCOME_UNKNOWN'
  | 'HANDLEOPS_REVERTED'
  | 'USEROP_REVERTED'
  | 'APPROVAL_UNCONFIRMED'
  | 'BAD_BATCH';

/**
 * Every failure from executeGatorCall.
 *
 * submitted: false  nothing reached the chain, or the receipt shows nothing
 *                   moved. Safe to release a reservation and say so.
 * submitted: true   the handleOps transaction was broadcast and its outcome is
 *                   UNKNOWN. txHash is set. Never release, reopen or say
 *                   "nothing was sent": reconcile from the receipt by hash.
 */
export class GatorExecError extends Error {
  readonly code: GatorErrorCode;
  readonly submitted: boolean;
  readonly txHash: string | null;
  readonly reason: string | null;
  constructor(
    code: GatorErrorCode,
    message: string,
    opts: { submitted?: boolean; txHash?: string | null; reason?: string | null } = {}
  ) {
    super(message);
    this.name = 'GatorExecError';
    this.code = code;
    this.submitted = opts.submitted ?? false;
    this.txHash = opts.txHash ?? null;
    this.reason = opts.reason ?? null;
  }
}

/** User copy for the executor's own outcomes; null means keep the caller's copy. */
export const GATOR_ERROR_COPY: Readonly<Partial<Record<GatorErrorCode, string>>> = Object.freeze({
  WOULD_REVERT: 'This would fail right now, so nothing was sent.',
  GAS_CEILING: 'This would fail right now, so nothing was sent.',
  ESTIMATE_UNAVAILABLE: 'Could not check this with the network right now, so nothing was sent. Try again shortly.',
  INSUFFICIENT_GAS_FUNDS: 'Not enough ETH to cover the network fee, so nothing was sent.',
  OUTCOME_UNKNOWN: 'Sent, and still confirming. Check again in a minute before trying again.',
  BROADCAST_REJECTED: 'The network refused this, so nothing was sent. Try again shortly.',
  APPROVAL_UNCONFIRMED: 'The approval did not confirm in time, so nothing else was sent. Try again in a minute.',
});

export function gatorErrorCopy(err: unknown): string | null {
  if (!(err instanceof Error) || err.name !== 'GatorExecError') return null;
  return GATOR_ERROR_COPY[(err as GatorExecError).code] || null;
}

/** True when a gator call's outcome is unknown (broadcast, not confirmed). */
export function outcomeUnknown(err: unknown): boolean {
  return err instanceof Error && err.name === 'GatorExecError' && (err as GatorExecError).submitted;
}

type AnyErr = {
  code?: string;
  data?: unknown;
  reason?: string;
  revert?: { name?: string; data?: unknown };
  shortMessage?: string;
  message?: string;
  info?: { error?: { message?: string; data?: unknown } };
  error?: { message?: string; data?: unknown };
};

function errText(err: unknown): string {
  const e = (err || {}) as AnyErr;
  return String(e.info?.error?.message || e.error?.message || e.shortMessage || e.message || '');
}

/** A node that has not seen the block we asked for yet. */
export function isMissingBlock(err: unknown): boolean {
  return /header not found|unknown block|block not found|not available|missing trie node|after last accepted block|block number .* (is )?(higher|greater|newer)|invalid block/i.test(
    errText(err)
  );
}

/** The call itself reverts (or cannot be paid for), as opposed to a network failure. */
/**
 * The call itself reverts (or cannot be paid for), as opposed to a network
 * failure. A node that has not reached the requested block is never a revert:
 * ethers wraps its "block not found" as CALL_EXCEPTION on an estimate.
 */
function isRevert(err: unknown): boolean {
  if (isMissingBlock(err)) return false;
  const e = (err || {}) as AnyErr;
  return e.code === 'CALL_EXCEPTION' || e.code === 'INSUFFICIENT_FUNDS' || /execution reverted|insufficient funds/i.test(errText(err));
}

/** Node answers that mean the transaction is already in its pool: it was sent. */
const ALREADY_KNOWN = /already known|known transaction|already imported|already exists|ALREADY_EXISTS/i;
/** ethers codes for a node that answered and refused the transaction. */
const REJECTION_CODES = ['NONCE_EXPIRED', 'INSUFFICIENT_FUNDS', 'REPLACEMENT_UNDERPRICED', 'UNSUPPORTED_OPERATION', 'CALL_EXCEPTION', 'INVALID_ARGUMENT', 'BAD_DATA'];

/**
 * What a failed broadcast means.
 *   accepted  the node already has it ("already known"): it was sent
 *   rejected  the node answered and refused it: never sent, settle as not sent
 *   unknown   no answer from the node (timeout, network, HTTP error): it may
 *             have been accepted, so the outcome is unknown
 * A JSON-RPC error response is an answer: ethers maps the common ones to the
 * codes above and wraps the rest as UNKNOWN_ERROR with the node's { code }.
 */
export function classifyBroadcastError(err: unknown): 'accepted' | 'rejected' | 'unknown' {
  const e = (err || {}) as AnyErr & { error?: { code?: unknown } };
  if (ALREADY_KNOWN.test(errText(err))) return 'accepted';
  if (REJECTION_CODES.includes(String(e.code))) return 'rejected';
  const rpc = (e.error || e.info?.error) as { code?: unknown } | undefined;
  if (e.code === 'UNKNOWN_ERROR' && rpc && typeof rpc.code === 'number') return 'rejected';
  return 'unknown';
}

/** Hex revert data carried by an ethers or JSON-RPC error, if any. */
function revertData(err: unknown): string | null {
  const e = (err || {}) as AnyErr;
  for (const d of [e.data, e.info?.error?.data, e.error?.data, e.revert?.data]) {
    if (typeof d === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(d)) return d;
  }
  return null;
}

/**
 * Why a call reverted, for logs: the Error(string) text, a Panic code, a
 * custom error's selector, or that there was no revert data at all (out of
 * gas, or an empty revert). Contract-chosen text, so printable ASCII and capped.
 * Mirror of lib/gatorExecute.js.
 */
function revertReason(err: unknown): string {
  const e = (err || {}) as AnyErr;
  const data = revertData(err);
  let reason: string | null = null;
  if (data) {
    try {
      const parsed = REVERT_IFACE.parseError(data);
      if (parsed && parsed.name === 'Error') reason = String(parsed.args[0]);
      if (parsed && parsed.name === 'Panic') reason = `panic 0x${(parsed.args[0] as bigint).toString(16)}`;
    } catch {
      reason = null;
    }
    if (!reason) reason = `custom error ${data.slice(0, 10)}`;
  }
  if (!reason && e.reason) reason = String(e.reason);
  if (!reason && e.revert?.name) reason = String(e.revert.name);
  if (!reason) reason = 'no revert data (out of gas or an empty revert)';
  return reason.replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The newest block this process saw a receipt for, per gator. A block number,
 * never a nonce or a balance: it only makes later reads fresher.
 */
export const lastReceiptBlock = new Map<string, number>();
const LAST_RECEIPT_CAP = 10_000;
const FRESH_READ_ATTEMPTS = 12;
const FRESH_READ_DELAY_MS = 500;

/**
 * Remember a receipt block for this gator. Bounded: the oldest entry is dropped
 * past the cap, which only means that account's next read starts from the
 * chain head again.
 */
function rememberReceiptBlock(gator: string, blockNumber: number): void {
  const seen = lastReceiptBlock.get(gator) || 0;
  if (blockNumber <= seen) return;
  lastReceiptBlock.delete(gator);
  lastReceiptBlock.set(gator, blockNumber);
  if (lastReceiptBlock.size > LAST_RECEIPT_CAP) {
    const oldest = lastReceiptBlock.keys().next().value;
    if (oldest !== undefined) lastReceiptBlock.delete(oldest);
  }
}

/**
 * Read state no older than minBlock. GIWA's RPC is load-balanced, so a read
 * right after a receipt can reach a node that has not seen that block. The
 * read is pinned to max(head, minBlock); a node that does not have that block
 * yet answers "not found", and the read is retried (about 6 s at most).
 */
export async function readAtLeast<T>(
  provider: ethers.Provider,
  minBlock: number | bigint | null | undefined,
  read: (blockTag: number | 'latest') => Promise<T>,
  opts: { attempts?: number; delayMs?: number } = {}
): Promise<T> {
  const attempts = opts.attempts ?? FRESH_READ_ATTEMPTS;
  const delayMs = opts.delayMs ?? FRESH_READ_DELAY_MS;
  let head = 0;
  try {
    head = Number(await provider.getBlockNumber());
  } catch {
    head = 0;
  }
  const tag = Math.max(head || 0, Number(minBlock || 0));
  if (!tag) return read('latest');
  let lastErr: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await read(tag);
    } catch (err) {
      if (!isMissingBlock(err)) throw err;
      lastErr = err;
      await sleep(delayMs);
    }
  }
  throw lastErr;
}

/**
 * Gas for the UserOp's call, refusing rather than guessing.
 *
 * Estimated exactly as handleOps runs it: EntryPoint calling the gator's
 * execute(), which then calls the target. Estimating the target call from the
 * gator address directly skips the gator's own code, and a payout back to the
 * gator then runs cold there: the DEX router pays ETH out with transfer()'s
 * 2,300 gas, which the gator's proxy cannot cover cold. Mirror of
 * lib/gatorExecute.js.
 *
 * eth_estimateGas is sent with the block as its second parameter: ethers'
 * estimateGas() drops blockTag, so the read pin was not applied to estimates.
 */
async function estimateInnerCall(
  provider: ethers.JsonRpcProvider,
  call: { entryPoint: string; gator: string; target: string; value: bigint; data: string; executeData?: string },
  minBlock: number | undefined
): Promise<bigint> {
  const tx = { from: call.entryPoint, to: call.gator, data: call.executeData || encodeExecuteCall(call.target, call.value, call.data) };
  const at = (blockTag: number | 'latest') => (blockTag === 'latest' ? 'latest' : ethers.toQuantity(blockTag));
  const once = () =>
    readAtLeast(provider, minBlock, async (blockTag) => BigInt(await provider.send('eth_estimateGas', [tx, at(blockTag)])));
  const refuse = (err: unknown) => {
    const reason = revertReason(err);
    // The decoded reason and which call it was, never the account's address.
    console.warn(`[gator] estimate refused: ${String(call.data || '0x').slice(0, 10)} on ${call.target}: ${reason}`);
    return new GatorExecError('WOULD_REVERT', `Inner call would revert: ${reason}`, { reason });
  };
  try {
    return await once();
  } catch (err) {
    if (isRevert(err)) throw refuse(err);
    try {
      await sleep(FRESH_READ_DELAY_MS);
      return await once();
    } catch (again) {
      if (isRevert(again)) throw refuse(again);
      throw new GatorExecError('ESTIMATE_UNAVAILABLE', 'Gas estimate unavailable');
    }
  }
}

/** Headroom for fee movement between the balance check and the submit. */
const PREFUND_MARGIN_BPS = 12_500n;

/**
 * ETH the account must still hold so EntryPoint can take its prefund.
 *
 * There is no paymaster: ops submits handleOps and is the beneficiary, but the
 * account itself pays. EntryPoint refunds the unused part into the account's
 * deposit, so a gator that has transacted before already covers some of the
 * next op; that is why the deposit is subtracted here.
 *
 * Returns 0 when the existing deposit already covers it.
 */
export function prefundShortfallWei(
  maxFeePerGas: bigint | number,
  depositWei: bigint | number
): bigint {
  const required = (GATOR_USEROP_GAS * BigInt(maxFeePerGas) * PREFUND_MARGIN_BPS) / 10_000n;
  const have = BigInt(depositWei || 0n);
  return required > have ? required - have : 0n;
}

/**
 * Live gas reserve for one gator. This replaces the flat config.gasBufferEth
 * on the gator path, where that constant is the wrong shape.
 *
 * Never throws. A reserve this cannot read must not turn a plain "not enough
 * ETH" into a generic failure, and if the fee read is really broken the send
 * itself is about to fail anyway.
 */
export async function gatorGasReserveWei(
  provider: ethers.JsonRpcProvider,
  gator: string,
  /** A fee-free merchant request being paid: the merchant gas budget may cover it. */
  gasSponsor: MerchantSponsor = null
): Promise<bigint> {
  let maxFee: bigint;
  try {
    const fee = await provider.getFeeData();
    const maxPrio = fee.maxPriorityFeePerGas || ethers.parseUnits('1', 'gwei');
    maxFee = fee.maxFeePerGas || maxPrio * 2n;
  } catch {
    maxFee = ethers.parseUnits('1', 'gwei');
  }
  let deposit = 0n;
  try {
    const ep = new ethers.Contract(gatorAddresses().entryPointV07, EP_IFACE, provider);
    deposit = await ep.balanceOf(ethers.getAddress(gator));
  } catch {
    deposit = 0n;
  }
  const shortfall = prefundShortfallWei(maxFee, deposit);
  // Flizy's gas top-up (web/lib/gasTopup.ts) will pay it: the wallet keeps nothing back for gas.
  if (shortfall > 0n && topupOn() && (await topupWouldCover({ supabase: await lazyDb(), wallet: gator, shortfallWei: shortfall, merchant: gasSponsor }))) {
    return 0n;
  }
  return shortfall;
}

/**
 * The database, loaded only when needed (a gas top-up, or Savings when the wallet
 * pays its own gas): ./supabase.ts loads the .env files when it is imported,
 * which nothing on the executor path may do otherwise.
 */
async function lazyDb() {
  return (await import('./supabase.ts')).getSupabase();
}

/** ETH this account set aside in Savings (web/lib/reserveStore.ts), or null when it cannot be read. */
async function savedEthWei(accountId: string): Promise<bigint | null> {
  try {
    const { loadReserveRows } = await import('./reserveStore.ts');
    const loaded = await loadReserveRows(await lazyDb(), accountId);
    if (!loaded.ok) return null;
    const row = loaded.rows.find((r) => r.asset === 'ETH');
    return row ? BigInt(row.amount) : 0n;
  } catch {
    return null;
  }
}

/** The gas top-up switch, read without throwing: a malformed setting means off here. */
function topupOn(): boolean {
  try {
    return topupConfig().enabled;
  } catch {
    return false;
  }
}

export function packU128(hi: bigint | number, lo: bigint | number): string {
  return ethers.toBeHex((BigInt(hi) << 128n) | BigInt(lo), 32);
}

function eip712Hash(
  domain: { name: string; version: string; chainId: number; verifyingContract: string },
  structHash: string
): string {
  const domainTypehash = ethers.keccak256(
    ethers.toUtf8Bytes(
      'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'
    )
  );
  const domainSeparator = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'bytes32', 'bytes32', 'uint256', 'address'],
      [
        domainTypehash,
        ethers.id(domain.name),
        ethers.id(domain.version),
        domain.chainId,
        domain.verifyingContract,
      ]
    )
  );
  return ethers.keccak256(ethers.concat(['0x1901', domainSeparator, structHash]));
}

const MODE_EXECUTE_IFACE = new ethers.Interface(['function execute(bytes32 _mode, bytes _executionCalldata) payable']);
/** ERC-7579 batch call type, default exec type: every call runs, or none does. */
export const BATCH_MODE = '0x01' + '00'.repeat(31);
/** More calls than this is not a batch Flizy builds. */
export const MAX_BATCH_CALLS = 4;

export type BatchCall = { target: string; value: bigint; data?: string };

export function encodeBatchExecuteCall(calls: BatchCall[]): string {
  const executions = calls.map((c) => [ethers.getAddress(c.target), BigInt(c.value || 0n), c.data && c.data !== '0x' ? c.data : '0x']);
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(['tuple(address target, uint256 value, bytes callData)[]'], [executions]);
  return MODE_EXECUTE_IFACE.encodeFunctionData('execute', [BATCH_MODE, encoded]);
}

/** The calls of a batch, checked, or null for a single call. Throws on a malformed batch. */
function batchCalls(calls: BatchCall[] | undefined): Required<BatchCall>[] | null {
  if (calls == null) return null;
  if (!Array.isArray(calls) || calls.length < 2 || calls.length > MAX_BATCH_CALLS) {
    throw new GatorExecError('BAD_BATCH', `A batch is 2 to ${MAX_BATCH_CALLS} calls`);
  }
  return calls.map((c) => {
    const value = BigInt(c.value || 0n);
    if (value < 0n || !ethers.isAddress(c.target)) throw new GatorExecError('BAD_BATCH', 'A batch call needs a target and a value');
    return { target: ethers.getAddress(c.target), value, data: c.data || '0x' };
  });
}

export function encodeExecuteCall(
  target: string,
  value: bigint | number,
  callData: string
): string {
  return EXECUTE_IFACE.encodeFunctionData('execute', [
    {
      target: ethers.getAddress(target),
      value: BigInt(value),
      callData: callData && callData !== '0x' ? callData : '0x',
    },
  ]);
}

export function userOpStructHash(userOp: UserOp, entryPoint: string): string {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      [
        'bytes32',
        'address',
        'uint256',
        'bytes32',
        'bytes32',
        'bytes32',
        'uint256',
        'bytes32',
        'bytes32',
        'address',
      ],
      [
        PACKED_USER_OP_TYPEHASH,
        userOp.sender,
        userOp.nonce,
        ethers.keccak256(userOp.initCode),
        ethers.keccak256(userOp.callData),
        userOp.accountGasLimits,
        userOp.preVerificationGas,
        userOp.gasFees,
        ethers.keccak256(userOp.paymasterAndData),
        entryPoint,
      ]
    )
  );
}

export function signUserOp(
  userOp: UserOp,
  ownerWallet: ethers.Wallet,
  chainId: number,
  entryPoint: string
): string {
  const typed = eip712Hash(
    {
      name: 'HybridDeleGator',
      version: '1',
      chainId,
      verifyingContract: userOp.sender,
    },
    userOpStructHash(userOp, entryPoint)
  );
  return ownerWallet.signingKey.sign(typed).serialized;
}

function opsWallet(provider: ethers.Provider): ethers.Wallet {
  const key = process.env.PRIVATE_KEY || '';
  if (!key) throw new Error('PRIVATE_KEY is required to submit HybridDeleGator UserOps');
  assertDistinctKeys();
  return new ethers.Wallet(key, provider);
}

export async function ensureGatorDeployed(
  accountId: string,
  provider: ethers.Provider
): Promise<string> {
  const addrs = gatorAddresses();
  const gator = predictGatorAddress(accountId);
  const code = await provider.getCode(gator);
  if (code && code !== '0x') return gator;
  const owner = deriveAgentWallet(accountId).address;
  const bytecode = gatorProxyBytecode(owner);
  const salt = gatorSalt(accountId);
  const ops = opsWallet(provider);
  const factory = new ethers.Contract(addrs.simpleFactory, FACTORY_IFACE, ops);
  const tx = await factory.deploy(bytecode, salt);
  const rcpt = await tx.wait();
  if (!rcpt || rcpt.status !== 1) {
    throw new Error(`HybridDeleGator deploy failed tx=${tx.hash}`);
  }
  // GIWA RPC is load-balanced; receipt can land before getCode sees the code.
  for (let i = 1; i <= 8; i += 1) {
    const after = await provider.getCode(gator);
    if (after && after !== '0x') return gator;
    await new Promise((r) => setTimeout(r, 400 * i));
  }
  throw new Error(`HybridDeleGator deploy left no code tx=${tx.hash}`);
}

/** How long to wait for a broadcast handleOps to be mined before calling it unknown. */
const RECEIPT_TIMEOUT_MS = 180_000;

/** A handleOps simulation that EntryPoint refused (FailedOp), decoded. */
function failedOpReason(err: unknown): string | null {
  const e = (err || {}) as AnyErr;
  const data = e.data || e.info?.error?.data || e.error?.data;
  if (typeof data !== 'string' || data.length < 10) return null;
  try {
    const parsed = EP_IFACE.parseError(data);
    return parsed && parsed.args && parsed.args.reason ? String(parsed.args.reason) : null;
  } catch {
    return null;
  }
}

/**
 * Execute a single call from the account's HybridDeleGator. Same order and
 * rules as lib/gatorExecute.js executeGatorCall: estimate (refuse on revert or
 * no estimate), clamp the call gas, read state no older than this gator's last
 * receipt, check value plus exact prefund (the prefund the wallet pays itself
 * from ETH outside Savings), sign, record the hash through
 * onBroadcast, broadcast, then wait. A node that answers no is
 * BROADCAST_REJECTED (not sent); no answer is OUTCOME_UNKNOWN with
 * submitted: true (classifyBroadcastError).
 */
export async function executeGatorCall(args: {
  accountId: string;
  provider: ethers.JsonRpcProvider;
  chainId?: number;
  target: string;
  value: bigint;
  data?: string;
  /** A batch run all or nothing in one UserOp (a payment and its fee); target, value and data are then not used. */
  calls?: BatchCall[];
  onBroadcast?: (txHash: string) => Promise<void> | void;
  /** ETH the account holds in Savings, null when unreadable. The live store by default. */
  savings?: (accountId: string) => Promise<bigint | null>;
  /** A fee-free merchant request being paid: the merchant gas budget pays the top-up (web/lib/gasTopup.ts). */
  gasSponsor?: MerchantSponsor;
}): Promise<{ txHash: string; receipt: ethers.TransactionReceipt; gator: string; callGasLimit: bigint }> {
  const { accountId, provider, target, onBroadcast } = args;
  const savings = args.savings ?? savedEthWei;
  const addrs = gatorAddresses();
  const batch = batchCalls(args.calls);
  const callData = args.data || '0x';
  const amount = batch ? batch.reduce((sum, c) => sum + c.value, 0n) : BigInt(args.value || 0n);
  const executeData = batch ? encodeBatchExecuteCall(batch) : encodeExecuteCall(target, amount, callData);
  const label = batch ? batch[0].target : target;
  const gator = await ensureGatorDeployed(accountId, provider);
  const owner = deriveAgentWallet(accountId).connect(provider);
  const ops = opsWallet(provider);
  const ep = new ethers.Contract(addrs.entryPointV07, EP_IFACE, ops);
  const resolvedChainId = args.chainId || Number((await provider.getNetwork()).chainId);

  const estimate = await estimateInnerCall(
    provider,
    { entryPoint: addrs.entryPointV07, gator, target: label, value: amount, data: batch ? executeData : callData, executeData },
    lastReceiptBlock.get(gator)
  );
  const callGas = callGasFor(estimate);
  if (callGas === null) {
    throw new GatorExecError('GAS_CEILING', `Call needs more than ${GATOR_CALL_GAS_CEILING} gas`, {
      reason: `estimate ${estimate}`,
    });
  }

  let signed: string | null = null;
  let txHash = '';
  let toppedUp = false;
  for (let attempt = 0; attempt < 2 && !signed; attempt += 1) {
    const floor = lastReceiptBlock.get(gator);
    const [nonce, balance, depositRead] = await Promise.all([
      readAtLeast(provider, floor, (blockTag) => ep.getNonce(gator, 0, { blockTag }) as Promise<bigint>),
      readAtLeast(provider, floor, (blockTag) => provider.getBalance(gator, blockTag)),
      readAtLeast(provider, floor, (blockTag) => ep.balanceOf(gator, { blockTag }) as Promise<bigint>),
    ]);
    let deposit = depositRead;
    const fee = await provider.getFeeData();
    const maxPrio = fee.maxPriorityFeePerGas || ethers.parseUnits('1', 'gwei');
    const maxFee = fee.maxFeePerGas || maxPrio * 2n;
    // With the gas top-up on, Flizy's top-up key pays the prefund into the
    // deposit first (web/lib/gasTopup.ts), at most once per call. Whatever it
    // cannot pay, the wallet's own ETH must, as before.
    const shortfall = prefundRequiredWei(callGas, maxFee, deposit);
    if (shortfall > 0n && !toppedUp && topupOn()) {
      toppedUp = true;
      const topup = await topUpGasDeposit({
        supabase: await lazyDb(),
        provider,
        entryPoint: addrs.entryPointV07,
        wallet: gator,
        accountId,
        chainId: args.chainId ?? null,
        shortfallWei: shortfall,
        merchant: args.gasSponsor ?? null,
      });
      if (topup.ok) deposit = await readAtLeast(provider, topup.blockNumber, (blockTag) => ep.balanceOf(gator, { blockTag }) as Promise<bigint>);
    }
    const walletPrefund = prefundRequiredWei(callGas, maxFee, deposit);
    if (BigInt(balance) < amount + walletPrefund) {
      throw new GatorExecError('INSUFFICIENT_GAS_FUNDS', 'Not enough ETH for value plus prefund');
    }
    // Gas the wallet pays itself must not come out of ETH set aside in Savings.
    if (walletPrefund > 0n) {
      const saved = await savings(accountId);
      if (saved === null || BigInt(balance) - saved < amount + walletPrefund) {
        throw new GatorExecError('INSUFFICIENT_GAS_FUNDS', saved === null ? 'Savings could not be read' : 'Prefund would come out of Savings');
      }
    }
    const userOp: UserOp = {
      sender: gator,
      nonce,
      initCode: '0x',
      callData: executeData,
      accountGasLimits: packU128(GATOR_VERIFICATION_GAS, callGas),
      preVerificationGas: GATOR_PREVERIFICATION_GAS,
      gasFees: packU128(maxPrio, maxFee),
      paymasterAndData: '0x',
      signature: '0x',
    };
    userOp.signature = signUserOp(userOp, owner, resolvedChainId, addrs.entryPointV07);
    try {
      const request = await ep.handleOps.populateTransaction([userOp], ops.address);
      const populated = await ops.populateTransaction(request);
      signed = await ops.signTransaction(populated);
      // A transaction hash is keccak256 of its signed serialisation.
      txHash = ethers.keccak256(signed);
    } catch (err) {
      const reason = failedOpReason(err);
      // AA25: the nonce was read from a node behind the one that simulated.
      // Wait for the head to move and build the op again, once.
      if (attempt === 0 && reason && /AA25/.test(reason)) {
        await sleep(FRESH_READ_DELAY_MS * 2);
        continue;
      }
      throw new GatorExecError('HANDLEOPS_REJECTED', 'EntryPoint refused the UserOp', {
        reason: reason || revertReason(err),
      });
    }
  }
  if (!signed) {
    throw new GatorExecError('HANDLEOPS_REJECTED', 'EntryPoint refused the UserOp', { reason: 'AA25 after retry' });
  }

  if (onBroadcast) {
    try {
      await onBroadcast(txHash);
    } catch (err) {
      throw new GatorExecError('RECORD_FAILED', 'Could not record the transaction before sending', {
        reason: errText(err).slice(0, 200),
      });
    }
  }

  try {
    await provider.broadcastTransaction(signed);
  } catch (err) {
    const kind = classifyBroadcastError(err);
    if (kind === 'rejected') {
      // The node answered no: it was never sent. Settled now as not sent.
      throw new GatorExecError('BROADCAST_REJECTED', 'The node refused the transaction', {
        txHash,
        reason: errText(err).slice(0, 200),
      });
    }
    if (kind === 'unknown') {
      throw new GatorExecError('OUTCOME_UNKNOWN', 'Broadcast did not answer', { submitted: true, txHash });
    }
    // 'accepted': the node already has it; wait for the receipt as usual.
  }

  let receipt: ethers.TransactionReceipt | null;
  try {
    receipt = await provider.waitForTransaction(txHash, 1, RECEIPT_TIMEOUT_MS);
  } catch {
    receipt = null;
  }
  if (!receipt) {
    throw new GatorExecError('OUTCOME_UNKNOWN', 'No receipt yet', { submitted: true, txHash });
  }
  rememberReceiptBlock(gator, receipt.blockNumber);

  if (receipt.status !== 1) {
    throw new GatorExecError('HANDLEOPS_REVERTED', 'HybridDeleGator UserOp failed on-chain', { txHash });
  }
  if (!userOpSucceeded(receipt, addrs.entryPointV07, gator)) {
    throw new GatorExecError('USEROP_REVERTED', 'HybridDeleGator UserOp reverted inside handleOps', { txHash });
  }
  return { txHash, receipt, gator, callGasLimit: callGas };
}

/**
 * An approval (or any call that moves no value on its own) ahead of the call
 * that does. Unconfirmed, it is reported as not sent (APPROVAL_UNCONFIRMED):
 * nothing of value moved and the main call was never made.
 */
export async function executeApprovalCall(
  args: Omit<Parameters<typeof executeGatorCall>[0], 'onBroadcast'>
): ReturnType<typeof executeGatorCall> {
  try {
    return await executeGatorCall(args);
  } catch (err) {
    if (outcomeUnknown(err)) {
      throw new GatorExecError('APPROVAL_UNCONFIRMED', 'Approval not confirmed', {
        txHash: (err as GatorExecError).txHash,
      });
    }
    throw err;
  }
}

/** True when the stored pointer is this account's predicted gator. */
export function pointerIsGator(accountId: string, stored: string | null | undefined): boolean {
  if (!stored || !ethers.isAddress(stored)) return false;
  try {
    return ethers.getAddress(stored) === ethers.getAddress(predictGatorAddress(accountId));
  } catch {
    return false;
  }
}
