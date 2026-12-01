// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {FlizyCheckoutReceiver} from "../src/pay/FlizyCheckoutReceiver.sol";
import {FlizyTestUSD} from "../src/dex/FlizyTestUSD.sol";

/// A token that answers transferFrom with false instead of reverting.
contract FalseToken {
    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }
}

/// A token that returns nothing at all, like some early ERC-20s.
contract SilentToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        require(balanceOf[from] >= amount, "silent: balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

/// A wallet that refuses ETH.
contract Refuser {
    receive() external payable {
        revert("no");
    }
}

/// A payee that pays the same quote again from inside the ETH it receives.
contract Reenterer {
    FlizyCheckoutReceiver public receiver;
    FlizyCheckoutReceiver.Quote quote;
    bytes signature;
    uint256 public calls;

    constructor(FlizyCheckoutReceiver r) {
        receiver = r;
    }

    function arm(FlizyCheckoutReceiver.Quote calldata q, bytes calldata sig) external {
        quote = q;
        signature = sig;
    }

    receive() external payable {
        calls += 1;
        if (calls == 1) receiver.payNative{value: quote.amount}(quote, signature);
    }
}

/**
 * Every path of FlizyCheckoutReceiver: a quote Flizy signed is paid in full,
 * split between the payee and the treasury in one transaction with one event,
 * and nothing is ever left on the contract. A quote that is changed, expired,
 * signed by anyone else, for another chain or contract, malleable, or over the
 * fee cap is refused, and every refusal reverts the whole payment.
 */
contract FlizyCheckoutReceiverTest is Test {
    event CheckoutPaid(
        bytes32 indexed invoiceId, address indexed payer, address indexed payee, address token, uint256 amount, uint256 fee
    );

    /// secp256k1 group order, for building the high-s twin of a signature.
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    FlizyCheckoutReceiver receiver;
    FlizyTestUSD tusd;
    uint256 signerKey;
    address signer;
    address treasury = makeAddr("treasury");
    address payer = makeAddr("payer");
    address payee = makeAddr("payee");
    bytes32 constant INVOICE = bytes32("checkout-1");

    function setUp() public {
        (signer, signerKey) = makeAddrAndKey("quote-signer");
        receiver = new FlizyCheckoutReceiver(signer, treasury);
        tusd = new FlizyTestUSD(1_000_000e6, payer);
        vm.deal(payer, 10 ether);
    }

    function quote(address token, uint256 amount, uint256 fee) internal view returns (FlizyCheckoutReceiver.Quote memory) {
        return FlizyCheckoutReceiver.Quote({
            invoiceId: INVOICE,
            payee: payee,
            token: token,
            amount: amount,
            fee: fee,
            deadline: block.timestamp + 15 minutes
        });
    }

    /// A real copy: assigning a memory struct only copies the reference.
    function copy(FlizyCheckoutReceiver.Quote memory q) internal pure returns (FlizyCheckoutReceiver.Quote memory) {
        return FlizyCheckoutReceiver.Quote(q.invoiceId, q.payee, q.token, q.amount, q.fee, q.deadline);
    }

    function sign(FlizyCheckoutReceiver.Quote memory q, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, receiver.hashQuote(q));
        return abi.encodePacked(r, s, v);
    }

    function sign(FlizyCheckoutReceiver.Quote memory q) internal view returns (bytes memory) {
        return sign(q, signerKey);
    }

    // --- the digest -------------------------------------------------------

    function test_hashQuote_isTheStandardEip712Digest() public view {
        FlizyCheckoutReceiver.Quote memory q = quote(address(tusd), 50e6, 25e4);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("FlizyCheckoutReceiver"),
                keccak256("1"),
                block.chainid,
                address(receiver)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Quote(bytes32 invoiceId,address payee,address token,uint256 amount,uint256 fee,uint256 deadline)"),
                q.invoiceId,
                q.payee,
                q.token,
                q.amount,
                q.fee,
                q.deadline
            )
        );
        assertEq(receiver.hashQuote(q), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        assertEq(receiver.QUOTE_TYPEHASH(), keccak256("Quote(bytes32 invoiceId,address payee,address token,uint256 amount,uint256 fee,uint256 deadline)"));
    }

    function test_constructor_fixesSignerAndTreasury_refusesZero() public {
        assertEq(receiver.quoteSigner(), signer);
        assertEq(receiver.treasury(), treasury);
        vm.expectRevert(FlizyCheckoutReceiver.ZeroAddress.selector);
        new FlizyCheckoutReceiver(address(0), treasury);
        vm.expectRevert(FlizyCheckoutReceiver.ZeroAddress.selector);
        new FlizyCheckoutReceiver(signer, address(0));
    }

    // --- ETH --------------------------------------------------------------

    function test_payNative_splitsAndEmits() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0.005 ether);
        bytes memory sig = sign(q);
        vm.expectEmit(true, true, true, true);
        emit CheckoutPaid(INVOICE, payer, payee, address(0), 1 ether, 0.005 ether);
        vm.prank(payer);
        receiver.payNative{value: 1 ether}(q, sig);
        assertEq(payee.balance, 0.995 ether);
        assertEq(treasury.balance, 0.005 ether);
        assertEq(payer.balance, 9 ether);
        assertEq(address(receiver).balance, 0);
    }

    function test_payNative_zeroFee_paysThePayeeEverything() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        bytes memory sig = sign(q);
        vm.prank(payer);
        receiver.payNative{value: 1 ether}(q, sig);
        assertEq(payee.balance, 1 ether);
        assertEq(treasury.balance, 0);
    }

    function test_payNative_needsExactlyTheAmount() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0.005 ether);
        bytes memory sig = sign(q);
        vm.startPrank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.WrongValue.selector);
        receiver.payNative{value: 0.995 ether}(q, sig);
        vm.expectRevert(FlizyCheckoutReceiver.WrongValue.selector);
        receiver.payNative{value: 1.5 ether}(q, sig);
        vm.stopPrank();
        assertEq(payer.balance, 10 ether);
    }

    function test_payNative_refusesATokenQuote() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(tusd), 1 ether, 0);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.WrongAsset.selector);
        receiver.payNative{value: 1 ether}(q, sig);
    }

    function test_payNative_revertsWholePaymentWhenPayeeOrTreasuryRefuses() public {
        Refuser refuser = new Refuser();
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0.01 ether);
        q.payee = address(refuser);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.NativeTransferFailed.selector);
        receiver.payNative{value: 1 ether}(q, sig);

        FlizyCheckoutReceiver refusing = new FlizyCheckoutReceiver(signer, address(refuser));
        FlizyCheckoutReceiver.Quote memory q2 = quote(address(0), 1 ether, 0.01 ether);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, refusing.hashQuote(q2));
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.NativeTransferFailed.selector);
        refusing.payNative{value: 1 ether}(q2, abi.encodePacked(r, s, v));

        assertEq(payer.balance, 10 ether);
        assertEq(payee.balance, 0);
    }

    function test_payNative_reentryOnlyPaysAgainInFull() public {
        Reenterer re = new Reenterer(receiver);
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0.1 ether);
        q.payee = address(re);
        bytes memory sig = sign(q);
        re.arm(q, sig);
        vm.deal(address(re), 0.1 ether);
        vm.prank(payer);
        receiver.payNative{value: 1 ether}(q, sig);
        // The payee used what it received (plus its own 0.1) to pay the same
        // quote again: the treasury got the fee twice, the contract nothing.
        assertEq(re.calls(), 2);
        assertEq(treasury.balance, 0.2 ether);
        assertEq(address(re).balance, 0.9 ether);
        assertEq(address(receiver).balance, 0);
    }

    function test_receive_refusesBareEth() public {
        vm.prank(payer);
        (bool ok,) = address(receiver).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(address(receiver).balance, 0);
    }

    // --- tokens -----------------------------------------------------------

    function test_payToken_splitsFromThePayerAndEmits() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(tusd), 50e6, 25e4);
        bytes memory sig = sign(q);
        vm.prank(payer);
        tusd.approve(address(receiver), 50e6);
        vm.expectEmit(true, true, true, true);
        emit CheckoutPaid(INVOICE, payer, payee, address(tusd), 50e6, 25e4);
        vm.prank(payer);
        receiver.payToken(q, sig);
        assertEq(tusd.balanceOf(payee), 4975e4);
        assertEq(tusd.balanceOf(treasury), 25e4);
        assertEq(tusd.balanceOf(address(receiver)), 0);
        assertEq(tusd.allowance(payer, address(receiver)), 0);
    }

    function test_payToken_cannotSpendSomeoneElsesApproval() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(tusd), 50e6, 25e4);
        bytes memory sig = sign(q);
        vm.prank(payer);
        tusd.approve(address(receiver), 50e6);
        // The payer is always msg.sender: a thief holding the quote pays from
        // its own balance, and has none.
        vm.prank(makeAddr("thief"));
        vm.expectRevert();
        receiver.payToken(q, sig);
        assertEq(tusd.balanceOf(payer), 1_000_000e6);
    }

    function test_payToken_refusesWithoutApproval() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(tusd), 50e6, 25e4);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert();
        receiver.payToken(q, sig);
    }

    function test_payToken_refusesAnEthQuoteAndANonContract() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1, 0);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.WrongAsset.selector);
        receiver.payToken(q, sig);

        FlizyCheckoutReceiver.Quote memory q2 = quote(makeAddr("eoa"), 1, 0);
        bytes memory sig2 = sign(q2);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.NotAToken.selector);
        receiver.payToken(q2, sig2);
    }

    function test_payToken_refusesATokenThatReturnsFalse() public {
        FalseToken bad = new FalseToken();
        FlizyCheckoutReceiver.Quote memory q = quote(address(bad), 100, 1);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert();
        receiver.payToken(q, sig);
    }

    function test_payToken_acceptsATokenThatReturnsNothing() public {
        SilentToken silent = new SilentToken();
        silent.mint(payer, 100);
        FlizyCheckoutReceiver.Quote memory q = quote(address(silent), 100, 10);
        bytes memory sig = sign(q);
        vm.prank(payer);
        receiver.payToken(q, sig);
        assertEq(silent.balanceOf(payee), 90);
        assertEq(silent.balanceOf(treasury), 10);
    }

    // --- the quote --------------------------------------------------------

    function test_refusesAQuoteSignedByAnyoneElse() public {
        (, uint256 otherKey) = makeAddrAndKey("someone-else");
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        bytes memory sig = sign(q, otherKey);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
        receiver.payNative{value: 1 ether}(q, sig);
    }

    function test_refusesAQuoteChangedInAnyField() public {
        FlizyCheckoutReceiver.Quote memory signed = quote(address(0), 1 ether, 0.01 ether);
        bytes memory sig = sign(signed);
        FlizyCheckoutReceiver.Quote[6] memory changed;
        for (uint256 i = 0; i < 6; i++) changed[i] = copy(signed);
        changed[0].invoiceId = bytes32("checkout-2");
        changed[1].payee = makeAddr("attacker");
        changed[2].fee = 0;
        changed[3].amount = 2 ether;
        changed[4].deadline = signed.deadline + 1;
        changed[5].fee = 0.02 ether;
        for (uint256 i = 0; i < 6; i++) {
            vm.prank(payer);
            vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
            receiver.payNative{value: changed[i].amount}(changed[i], sig);
        }
        // The token field: a signed ETH quote cannot pay in a token either.
        FlizyCheckoutReceiver.Quote memory asToken = copy(signed);
        asToken.token = address(tusd);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
        receiver.payToken(asToken, sig);
    }

    function test_refusesAQuoteForAnotherContractOrChain() public {
        FlizyCheckoutReceiver other = new FlizyCheckoutReceiver(signer, treasury);
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, other.hashQuote(q));
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
        receiver.payNative{value: 1 ether}(q, abi.encodePacked(r, s, v));

        bytes memory sig = sign(q);
        vm.chainId(block.chainid + 1);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
        receiver.payNative{value: 1 ether}(q, sig);
    }

    function test_refusesTheMalleableTwinOfAGoodSignature() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, receiver.hashQuote(q));
        bytes32 highS = bytes32(N - uint256(s));
        uint8 flipped = v == 27 ? 28 : 27;
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
        receiver.payNative{value: 1 ether}(q, abi.encodePacked(r, highS, flipped));
    }

    function test_refusesMalformedSignatures() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        bytes memory good = sign(q);
        bytes[3] memory bad = [bytes(""), new bytes(64), abi.encodePacked(good, bytes1(0x00))];
        for (uint256 i = 0; i < bad.length; i++) {
            vm.prank(payer);
            vm.expectRevert(FlizyCheckoutReceiver.BadSignature.selector);
            receiver.payNative{value: 1 ether}(q, bad[i]);
        }
    }

    function test_refusesAnExpiredQuote_untilItsLastSecond() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        bytes memory sig = sign(q);
        vm.warp(q.deadline);
        vm.prank(payer);
        receiver.payNative{value: 0.5 ether}(_half(q), sign(_half(q)));
        vm.warp(q.deadline + 1);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.QuoteExpired.selector);
        receiver.payNative{value: 1 ether}(q, sig);
    }

    function _half(FlizyCheckoutReceiver.Quote memory q) internal pure returns (FlizyCheckoutReceiver.Quote memory h) {
        h = copy(q);
        h.amount = q.amount / 2;
    }

    function test_feeCap_aTenthIsAllowed_aUnitMoreIsNot() public {
        FlizyCheckoutReceiver.Quote memory atCap = quote(address(0), 1 ether, 0.1 ether);
        bytes memory sig = sign(atCap);
        vm.prank(payer);
        receiver.payNative{value: 1 ether}(atCap, sig);
        assertEq(treasury.balance, 0.1 ether);

        FlizyCheckoutReceiver.Quote memory over = quote(address(0), 1 ether, 0.1 ether + 1);
        bytes memory sig2 = sign(over);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.FeeTooHigh.selector);
        receiver.payNative{value: 1 ether}(over, sig2);
    }

    function test_refusesZeroPayeeAndZeroAmount() public {
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), 1 ether, 0);
        q.payee = address(0);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.ZeroAddress.selector);
        receiver.payNative{value: 1 ether}(q, sig);

        FlizyCheckoutReceiver.Quote memory zero = quote(address(0), 0, 0);
        bytes memory sig2 = sign(zero);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.ZeroAmount.selector);
        receiver.payNative(zero, sig2);
    }

    // --- nothing is ever kept ----------------------------------------------

    function testFuzz_payNative_splitsExactly_keepsNothing(uint96 amount, uint96 feeSeed) public {
        vm.assume(amount > 0);
        uint256 fee = uint256(feeSeed) % (uint256(amount) / 10 + 1);
        vm.deal(payer, amount);
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), amount, fee);
        bytes memory sig = sign(q);
        vm.prank(payer);
        receiver.payNative{value: amount}(q, sig);
        assertEq(payee.balance, amount - fee);
        assertEq(treasury.balance, fee);
        assertEq(address(receiver).balance, 0);
    }

    function testFuzz_payToken_splitsExactly_keepsNothing(uint64 amount, uint64 feeSeed) public {
        vm.assume(amount > 0 && amount <= 1_000_000e6);
        uint256 fee = uint256(feeSeed) % (uint256(amount) / 10 + 1);
        FlizyCheckoutReceiver.Quote memory q = quote(address(tusd), amount, fee);
        bytes memory sig = sign(q);
        vm.prank(payer);
        tusd.approve(address(receiver), amount);
        vm.prank(payer);
        receiver.payToken(q, sig);
        assertEq(tusd.balanceOf(payee), amount - fee);
        assertEq(tusd.balanceOf(treasury), fee);
        assertEq(tusd.balanceOf(address(receiver)), 0);
    }

    function testFuzz_feeOverTheCap_alwaysRefused(uint96 amount, uint96 extra) public {
        vm.assume(amount > 0 && extra > 0);
        uint256 fee = uint256(amount) / 10 + extra;
        vm.deal(payer, amount);
        FlizyCheckoutReceiver.Quote memory q = quote(address(0), amount, fee);
        bytes memory sig = sign(q);
        vm.prank(payer);
        vm.expectRevert(FlizyCheckoutReceiver.FeeTooHigh.selector);
        receiver.payNative{value: amount}(q, sig);
    }
}

/**
 * A quote signed by Flizy's server code (web/lib/checkoutQuote.ts and
 * lib/api/checkoutQuote.js produce this same signature; test/checkoutReceiver.test.js
 * holds them to it) is accepted by the contract at its deployed address on
 * GIWA Sepolia. The key is a test key, never a real one.
 */
contract FlizyCheckoutReceiverServerVectorTest is Test {
    address constant DEPLOYED = 0x52a72cB86Ed5aeC81aF90A6ED79eBBd3BdE52ee3;
    address constant VECTOR_SIGNER = 0x67Fa305D30b73c4b44e4808dBF24192BC0D0691D;
    address constant PAYEE = 0x1111111111111111111111111111111111111111;
    bytes constant SIGNATURE =
        hex"82666361708723c3edb5221e741c793d0eb2e04d8f2e39308fc9bfb4b11cf32f5cf42b55d6e445ea4f6114ffd087b736334eb18e6b241435466c41aec0d5366f1b";

    function test_acceptsAQuoteTheServerSigned() public {
        vm.chainId(91342);
        address treasury = makeAddr("treasury");
        deployCodeTo("FlizyCheckoutReceiver.sol:FlizyCheckoutReceiver", abi.encode(VECTOR_SIGNER, treasury), DEPLOYED);
        FlizyCheckoutReceiver receiver = FlizyCheckoutReceiver(payable(DEPLOYED));
        FlizyCheckoutReceiver.Quote memory q = FlizyCheckoutReceiver.Quote({
            invoiceId: 0xabababababababababababababababababababababababababababababababab,
            payee: PAYEE,
            token: address(0),
            amount: 1 ether,
            fee: 0.005 ether,
            deadline: 1_800_000_900
        });
        vm.warp(1_800_000_000);
        address payer = makeAddr("payer");
        vm.deal(payer, 1 ether);
        vm.prank(payer);
        receiver.payNative{value: 1 ether}(q, SIGNATURE);
        assertEq(PAYEE.balance, 0.995 ether);
        assertEq(treasury.balance, 0.005 ether);
    }
}
