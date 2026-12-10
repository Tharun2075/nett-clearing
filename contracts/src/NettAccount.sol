// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccount, IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/draft-ERC4337Utils.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";

/// @title NettAccount
/// @notice ERC-4337 v0.7 smart account for one business (SimpleAccount pattern, written on the
///         MIT OpenZeppelin 4337 interfaces). The owner key can do anything. A session key can do
///         ONE thing: call `settle(bytes32[],uint256,uint64)` on one target (the ClearingHouse),
///         with zero value and a `maxDebit` at or below its cap, until its expiry, unless revoked.
/// @dev Signatures are EIP-191 personal_sign over the userOpHash, 65 bytes.
///      validateUserOp never reads block.timestamp (bundlers ban TIMESTAMP in validation): session
///      expiry is returned as the packed validUntil, which the EntryPoint enforces ("AA22 expired").
contract NettAccount is IAccount, Initializable {
    struct Session {
        address target;
        bytes4 selector;
        uint128 maxDebit;
        uint48 validUntil;
        bool revoked;
    }

    /// @notice settle(bytes32[],uint256,uint64), the only call a session key may make.
    bytes4 public constant SETTLE_SELECTOR = bytes4(keccak256("settle(bytes32[],uint256,uint64)"));

    IEntryPoint public immutable entryPoint;
    address public owner;
    mapping(address key => Session) private _sessions;

    event AccountInitialized(IEntryPoint indexed entryPoint, address indexed owner);
    event SessionKeySet(
        address indexed key, address indexed target, bytes4 selector, uint128 maxDebit, uint48 validUntil
    );
    event SessionKeyRevoked(address indexed key);

    // Errors named in the spec.
    error WrongTarget();
    error WrongSelector();
    error CapExceeded();
    error SessionRevoked();
    error SessionExpired();
    // Extra errors.
    error NotOwnerOrEntryPoint();
    error NotEntryPoint();
    error UnknownSession();
    error ValueNotAllowed();
    error BadCallData();
    error BadSessionKey();
    error LengthMismatch();

    constructor(IEntryPoint entryPoint_) {
        entryPoint = entryPoint_;
        _disableInitializers();
    }

    function initialize(address owner_) external initializer {
        if (owner_ == address(0)) revert BadSessionKey();
        owner = owner_;
        emit AccountInitialized(entryPoint, owner_);
    }

    receive() external payable {}

    // ---------------------------------------------------------------- execution

    function execute(address target, uint256 value, bytes calldata data) external {
        _onlyOwnerOrEntryPoint();
        _call(target, value, data);
    }

    function executeBatch(address[] calldata targets, uint256[] calldata values, bytes[] calldata datas) external {
        _onlyOwnerOrEntryPoint();
        if (targets.length != datas.length || (values.length != 0 && values.length != targets.length)) {
            revert LengthMismatch();
        }
        for (uint256 i; i < targets.length; ++i) {
            _call(targets[i], values.length == 0 ? 0 : values[i], datas[i]);
        }
    }

    // ---------------------------------------------------------------- session keys

    /// @notice Grant (or replace) a session key. Owner, EntryPoint (owner-signed op) or self only.
    function setSessionKey(address key, address target, bytes4 selector, uint128 maxDebit, uint48 validUntil)
        external
    {
        _onlyOwnerOrEntryPointOrSelf();
        if (key == address(0) || key == owner || target == address(0)) revert BadSessionKey();
        if (selector != SETTLE_SELECTOR) revert WrongSelector();
        if (validUntil <= block.timestamp) revert SessionExpired();
        _sessions[key] = Session(target, selector, maxDebit, validUntil, false);
        emit SessionKeySet(key, target, selector, maxDebit, validUntil);
    }

    /// @notice Revoke a session key for good (until set again by the owner).
    function revokeSessionKey(address key) external {
        _onlyOwnerOrEntryPointOrSelf();
        if (_sessions[key].target == address(0)) revert UnknownSession();
        _sessions[key].revoked = true;
        emit SessionKeyRevoked(key);
    }

    function sessionOf(address key) external view returns (Session memory) {
        return _sessions[key];
    }

    /// @notice Off-chain/simulation helper: reverts with the exact reason a session op would fail.
    function checkSessionCall(address key, bytes calldata callData) external view returns (bool) {
        Session memory s = _sessions[key];
        if (s.target == address(0)) revert UnknownSession();
        if (s.revoked) revert SessionRevoked();
        if (block.timestamp > s.validUntil) revert SessionExpired();
        _checkSessionCall(s, callData);
        return true;
    }

    // ---------------------------------------------------------------- ERC-4337

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        returns (uint256 validationData)
    {
        if (msg.sender != address(entryPoint)) revert NotEntryPoint();
        validationData = _validate(userOp, userOpHash);
        if (missingAccountFunds != 0) {
            // Ignore failure: the EntryPoint checks the deposit itself.
            (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
            (ok);
        }
    }

    function getNonce() external view returns (uint256) {
        return entryPoint.getNonce(address(this), 0);
    }

    function _validate(PackedUserOperation calldata userOp, bytes32 userOpHash) private view returns (uint256) {
        (address signer, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(userOpHash), userOp.signature);
        if (err != ECDSA.RecoverError.NoError) return ERC4337Utils.SIG_VALIDATION_FAILED;
        if (signer == owner) return ERC4337Utils.SIG_VALIDATION_SUCCESS;

        Session memory s = _sessions[signer];
        if (s.target == address(0)) return ERC4337Utils.SIG_VALIDATION_FAILED;
        if (s.revoked) revert SessionRevoked();
        _checkSessionCall(s, userOp.callData);
        return ERC4337Utils.packValidationData(true, 0, s.validUntil);
    }

    /// @dev callData must be execute(s.target, 0, settle(ids, maxDebit, deadline)) with maxDebit <= cap.
    function _checkSessionCall(Session memory s, bytes calldata callData) private pure {
        if (callData.length < 4 || bytes4(callData[:4]) != this.execute.selector) revert WrongSelector();
        (address target, uint256 value, bytes memory data) = abi.decode(callData[4:], (address, uint256, bytes));
        if (target != s.target) revert WrongTarget();
        if (value != 0) revert ValueNotAllowed();
        if (data.length < 100 || bytes4(data) != s.selector) revert WrongSelector();
        uint256 maxDebit;
        assembly ("memory-safe") {
            // data layout: [len][selector 4][ids offset 32][maxDebit 32]... -> maxDebit at data+32+36
            maxDebit := mload(add(data, 68))
        }
        if (maxDebit > s.maxDebit) revert CapExceeded();
    }

    // ---------------------------------------------------------------- internals

    function _call(address target, uint256 value, bytes memory data) private {
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _onlyOwnerOrEntryPoint() private view {
        if (msg.sender != owner && msg.sender != address(entryPoint)) revert NotOwnerOrEntryPoint();
    }

    function _onlyOwnerOrEntryPointOrSelf() private view {
        if (msg.sender != owner && msg.sender != address(entryPoint) && msg.sender != address(this)) {
            revert NotOwnerOrEntryPoint();
        }
    }
}
