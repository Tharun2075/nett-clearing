// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title BusinessRegistry
/// @notice Maps a business id to its smart account (who pays and gets paid), its invoice signer and
///         a profile hash. Each business also keeps a list of counterparties it is willing to settle
///         with. An owned, ERC-8004-style identity adapter: the canonical ERC-8004 registry is not
///         deployed on Aevum (chain 44005). No admin, no upgrades: only a business's own account can
///         change its record.
contract BusinessRegistry {
    struct Business {
        address account;
        address signer;
        bytes32 profileHash;
        bool active;
    }

    mapping(bytes32 id => Business) private _businesses;
    mapping(address account => bytes32 id) public idOf;
    mapping(bytes32 id => mapping(bytes32 other => bool)) private _allowed;

    event BusinessRegistered(bytes32 indexed id, address indexed account, address signer, bytes32 profileHash);
    event SignerSet(bytes32 indexed id, address signer);
    event CounterpartySet(bytes32 indexed id, bytes32 indexed other, bool allowed);

    error ZeroId();
    error ZeroAddress();
    error NotAccount();
    error AlreadyRegistered();
    error AccountInUse();
    error UnknownBusiness();
    error SelfCounterparty();

    /// @notice Register a business. Must be sent by the business's own account.
    function registerBusiness(bytes32 id, address account, address signer, bytes32 profileHash) external {
        if (id == bytes32(0)) revert ZeroId();
        if (account == address(0) || signer == address(0)) revert ZeroAddress();
        if (msg.sender != account) revert NotAccount();
        if (_businesses[id].active) revert AlreadyRegistered();
        if (idOf[account] != bytes32(0)) revert AccountInUse();

        _businesses[id] = Business({account: account, signer: signer, profileHash: profileHash, active: true});
        idOf[account] = id;
        emit BusinessRegistered(id, account, signer, profileHash);
    }

    /// @notice Rotate the key that signs invoices for this business.
    function setSigner(bytes32 id, address signer) external {
        _onlyAccount(id);
        if (signer == address(0)) revert ZeroAddress();
        _businesses[id].signer = signer;
        emit SignerSet(id, signer);
    }

    /// @notice Allow or block settling with another registered business.
    function setCounterparty(bytes32 id, bytes32 other, bool allowed) external {
        _onlyAccount(id);
        if (other == id) revert SelfCounterparty();
        if (!_businesses[other].active) revert UnknownBusiness();
        _allowed[id][other] = allowed;
        emit CounterpartySet(id, other, allowed);
    }

    function resolve(bytes32 id)
        external
        view
        returns (address account, address signer, bytes32 profileHash, bool active)
    {
        Business storage b = _businesses[id];
        return (b.account, b.signer, b.profileHash, b.active);
    }

    function accountOf(bytes32 id) external view returns (address) {
        return _businesses[id].account;
    }

    function signerOf(bytes32 id) external view returns (address) {
        return _businesses[id].signer;
    }

    function isActive(bytes32 id) external view returns (bool) {
        return _businesses[id].active;
    }

    /// @notice True when `id` has allowed settling with `other`.
    function isAllowed(bytes32 id, bytes32 other) external view returns (bool) {
        return _allowed[id][other];
    }

    function _onlyAccount(bytes32 id) private view {
        Business storage b = _businesses[id];
        if (!b.active) revert UnknownBusiness();
        if (msg.sender != b.account) revert NotAccount();
    }
}
