// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IEntryPoint} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {BusinessRegistry} from "../src/BusinessRegistry.sol";
import {ClearingHouse} from "../src/ClearingHouse.sol";
import {NettAccountFactory} from "../src/NettAccountFactory.sol";

/// @notice Deploys Registry -> ClearingHouse (deploys its InvoiceBook) -> NettAccountFactory and
///         writes ../deployments/<DEPLOY_NAME>.json (default "aevum").
///   forge script script/DeployNett.s.sol --rpc-url aevum --broadcast --legacy --with-gas-price 1gwei
///   Env: PRIVATE_KEY (deployer; or pass --account/--unlocked instead), optional TOKEN (default tUSD8), ENTRY_POINT (default v0.7), DEPLOY_NAME.
contract DeployNett is Script {
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address internal constant EP_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    function run() external {
        address token = vm.envOr("TOKEN", TUSD8);
        address ep = vm.envOr("ENTRY_POINT", EP_V07);
        string memory name = vm.envOr("DEPLOY_NAME", string("aevum"));
        require(token.code.length > 0, "token has no code");
        require(ep.code.length > 0, "EntryPoint v0.7 has no code");

        uint256 deployBlock = block.number;
        uint256 pk = vm.envOr("PRIVATE_KEY", uint256(0));
        if (pk != 0) vm.startBroadcast(pk);
        else vm.startBroadcast(); // --account <keystore> or --unlocked --sender <addr>
        BusinessRegistry reg = new BusinessRegistry();
        ClearingHouse ch = new ClearingHouse(IERC20(token), reg);
        NettAccountFactory factory = new NettAccountFactory(IEntryPoint(ep));
        vm.stopBroadcast();

        string memory a = "addresses";
        vm.serializeAddress(a, "token", token);
        vm.serializeAddress(a, "entryPoint", ep);
        vm.serializeAddress(a, "businessRegistry", address(reg));
        vm.serializeAddress(a, "clearingHouse", address(ch));
        vm.serializeAddress(a, "invoiceBook", address(ch.book()));
        vm.serializeAddress(a, "nettAccountFactory", address(factory));
        string memory addrs = vm.serializeAddress(a, "nettAccountImplementation", address(factory.accountImplementation()));

        string memory o = "root";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeUint(o, "deployBlock", deployBlock);
        vm.serializeString(o, "abis", "deployments/abi");
        string memory json = vm.serializeString(o, "addresses", addrs);
        vm.writeJson(json, string.concat("../deployments/", name, ".json"));

        console2.log("BusinessRegistry  ", address(reg));
        console2.log("ClearingHouse     ", address(ch));
        console2.log("InvoiceBook       ", address(ch.book()));
        console2.log("NettAccountFactory", address(factory));
    }
}
