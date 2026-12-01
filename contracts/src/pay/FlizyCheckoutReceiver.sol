// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Lets any wallet pay a Flizy Pay API checkout, with Flizy's fee
/// taken out of what the platform receives.
/// @dev Each payment carries a quote Flizy signed (EIP-712): which checkout,
/// to whom, in what, how much and the fee. The payer sends `amount`; the payee
/// gets `amount - fee` and Flizy's treasury gets `fee`, in the same
/// transaction. Nothing is ever held here.
///
/// There is no owner, no pause, no storage and no way to sweep. The quote
/// signer and the treasury are fixed at deploy: changing either means a new
/// contract. A fee is never more than a tenth of the payment, so even a leaked
/// signer key cannot take more than that from a payment, and it can only ever
/// send fees to the treasury fixed here.
///
/// A quote is not tied to a payer and may be paid more than once before its
/// deadline: every use pays the payee and the fee in full, so reuse takes
/// nothing from anyone. Flizy's server counts each payment toward its checkout
/// from the CheckoutPaid event, and only from this contract's address.
contract FlizyCheckoutReceiver is EIP712 {
    using SafeERC20 for IERC20;

    /// @param invoiceId The checkout being paid, as Flizy names it. Opaque here.
    /// @param payee The platform's wallet.
    /// @param token address(0) for native ETH.
    /// @param amount What the payer sends, fee included.
    /// @param fee Flizy's part of `amount`.
    /// @param deadline The last second, as a unix time, the quote can be paid.
    struct Quote {
        bytes32 invoiceId;
        address payee;
        address token;
        uint256 amount;
        uint256 fee;
        uint256 deadline;
    }

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(bytes32 invoiceId,address payee,address token,uint256 amount,uint256 fee,uint256 deadline)"
    );

    /// @notice A fee is at most amount / MAX_FEE_DIVISOR: a tenth.
    uint256 public constant MAX_FEE_DIVISOR = 10;

    /// @notice The key Flizy signs quotes with.
    address public immutable quoteSigner;
    /// @notice Where every fee goes.
    address public immutable treasury;

    /// @param amount What the payer sent, fee included; the payee got amount - fee.
    event CheckoutPaid(
        bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount, uint256 fee
    );

    error ZeroAddress();
    error ZeroAmount();
    error FeeTooHigh();
    error QuoteExpired();
    error BadSignature();
    error WrongAsset();
    error WrongValue();
    error NotAToken();
    error NativeTransferFailed();

    constructor(address quoteSigner_, address treasury_) EIP712("FlizyCheckoutReceiver", "1") {
        if (quoteSigner_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        quoteSigner = quoteSigner_;
        treasury = treasury_;
    }

    /// @notice The EIP-712 digest Flizy signs for `q`, on this chain and this contract.
    function hashQuote(Quote calldata q) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(QUOTE_TYPEHASH, q.invoiceId, q.payee, q.token, q.amount, q.fee, q.deadline))
        );
    }

    /// @notice Pay a checkout in ETH: send exactly `q.amount`.
    function payNative(Quote calldata q, bytes calldata signature) external payable {
        _check(q, signature);
        if (q.token != address(0)) revert WrongAsset();
        if (msg.value != q.amount) revert WrongValue();
        emit CheckoutPaid(q.invoiceId, msg.sender, q.payee, address(0), q.amount, q.fee);
        _sendNative(q.payee, q.amount - q.fee);
        if (q.fee != 0) _sendNative(treasury, q.fee);
    }

    /// @notice Pay a checkout in `q.token`, straight from the payer, who must
    /// first approve this contract for at least `q.amount`.
    function payToken(Quote calldata q, bytes calldata signature) external {
        _check(q, signature);
        if (q.token == address(0)) revert WrongAsset();
        if (q.token.code.length == 0) revert NotAToken();
        emit CheckoutPaid(q.invoiceId, msg.sender, q.payee, q.token, q.amount, q.fee);
        IERC20 token = IERC20(q.token);
        token.safeTransferFrom(msg.sender, q.payee, q.amount - q.fee);
        if (q.fee != 0) token.safeTransferFrom(msg.sender, treasury, q.fee);
    }

    /// @dev ETH sent without a quote is refused, not kept.
    receive() external payable {
        revert WrongValue();
    }

    function _check(Quote calldata q, bytes calldata signature) private view {
        if (q.payee == address(0)) revert ZeroAddress();
        if (q.amount == 0) revert ZeroAmount();
        if (q.fee > q.amount / MAX_FEE_DIVISOR) revert FeeTooHigh();
        if (block.timestamp > q.deadline) revert QuoteExpired();
        // tryRecover refuses malformed and malleable signatures (high s).
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hashQuote(q), signature);
        if (err != ECDSA.RecoverError.NoError || signer != quoteSigner) revert BadSignature();
    }

    function _sendNative(address to, uint256 value) private {
        (bool ok,) = to.call{value: value}("");
        if (!ok) revert NativeTransferFailed();
    }
}
