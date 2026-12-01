// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/pay/FlizyCheckoutReceiver.sol";

/// @notice Deploy FlizyCheckoutReceiver on GIWA Sepolia. One transaction, no
/// owner: the quote signer and the treasury are fixed here and never change.
///
/// Env: PRIVATE_KEY (the deployer), CHECKOUT_QUOTE_SIGNER (the address of the
/// key Flizy's server signs quotes with, not the key itself) and
/// FEE_TREASURY_ADDRESS (where fees go). The signer may be the deployer's own
/// address; both must be given explicitly, so neither is fixed by accident.
contract DeployCheckoutReceiver is Script {
    uint256 constant GIWA_SEPOLIA = 91342;

    function run() external {
        require(block.chainid == GIWA_SEPOLIA, "wrong chain");
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address signer = vm.envAddress("CHECKOUT_QUOTE_SIGNER");
        address treasury = vm.envAddress("FEE_TREASURY_ADDRESS");

        vm.startBroadcast(pk);
        FlizyCheckoutReceiver receiver = new FlizyCheckoutReceiver(signer, treasury);
        vm.stopBroadcast();

        console2.log("CHECKOUT_RECEIVER", address(receiver));
        console2.log("quote signer", receiver.quoteSigner());
        console2.log("treasury", receiver.treasury());
    }
}
