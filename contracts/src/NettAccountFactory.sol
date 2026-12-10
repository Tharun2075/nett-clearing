// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IEntryPoint} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {NettAccount} from "./NettAccount.sol";

/// @title NettAccountFactory
/// @notice Deploys NettAccounts as EIP-1167 minimal clones at CREATE2 addresses, so an account's
///         address is known (and can be funded) before it exists. Usable as ERC-4337 initCode.
contract NettAccountFactory {
    NettAccount public immutable accountImplementation;

    event AccountCreated(address indexed account, address indexed owner, uint256 salt);

    constructor(IEntryPoint entryPoint_) {
        accountImplementation = new NettAccount(entryPoint_);
    }

    /// @notice Deploy the account for (owner, salt), or return it if it already exists.
    function createAccount(address owner, uint256 salt) external returns (NettAccount account) {
        address predicted = getAddress(owner, salt);
        if (predicted.code.length != 0) return NettAccount(payable(predicted));
        account = NettAccount(payable(Clones.cloneDeterministic(address(accountImplementation), _salt(owner, salt))));
        account.initialize(owner);
        emit AccountCreated(address(account), owner, salt);
    }

    function getAddress(address owner, uint256 salt) public view returns (address) {
        return Clones.predictDeterministicAddress(address(accountImplementation), _salt(owner, salt));
    }

    function _salt(address owner, uint256 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(owner, salt));
    }
}
