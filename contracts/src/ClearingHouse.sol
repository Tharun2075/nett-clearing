// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BusinessRegistry} from "./BusinessRegistry.sol";
import {InvoiceBook} from "./InvoiceBook.sol";

/// @title ClearingHouse
/// @notice Settles a cycle of mutual invoices by moving only the NET amounts. It computes every
///         party's net position itself, needs exactly one net payer, and that payer's own account
///         must send the transaction (directly or as an ERC-4337 UserOperation). The payer's
///         policy (on/off, per-settlement cap, daily cap, expiry, allowed counterparties) is checked
///         on-chain before any token moves. Tokens go straight from the payer to each receiver:
///         this contract never holds funds. No admin, no withdraw, no upgrades.
contract ClearingHouse is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Policy {
        bool enabled;
        uint128 perSettlementCap;
        uint128 dailyCap;
        uint64 validUntil;
        uint128 spentToday;
        uint64 dayStart;
    }

    /// @dev Working state of one settle() call (kept in memory to stay under the stack limit).
    struct Cycle {
        bytes32[] parties;
        int256[] nets;
        uint256 n;
        uint256 gross;
        uint256 payerIdx;
        bytes32 payer;
        address payerAccount;
        uint256 debit;
    }

    uint256 public constant MAX_INVOICES = 8;
    uint256 public constant MAX_PARTIES = 8;

    IERC20 public immutable token;
    BusinessRegistry public immutable registry;
    InvoiceBook public immutable book;

    mapping(bytes32 business => Policy) private _policies;

    event PolicySet(bytes32 indexed business, uint128 perSettlementCap, uint128 dailyCap, uint64 validUntil);
    event PolicyDisabledEvent(bytes32 indexed business);
    event NettingSettled(
        bytes32 indexed cycleId, bytes32 indexed payer, uint256 gross, uint256 netMovement, bytes32[] ids
    );
    event NetTransfer(bytes32 indexed cycleId, bytes32 indexed from, bytes32 indexed to, uint256 amount);

    // Errors named in the spec.
    error NotPayer();
    error WrongPayerCount();
    error CapExceeded();
    error DailyCapExceeded();
    error PolicyDisabled();
    error PolicyExpired();
    error NotAllowedCounterparty();
    error AlreadySettled();
    error NotDue();
    error DeadlinePassed();
    error TooManyInvoices();
    // Extra errors.
    error EmptyCycle();
    error DuplicateInvoice();
    error UnknownInvoice();
    error TooManyParties();
    error UnknownBusiness();
    error NotBusinessAccount();
    error BadPolicy();

    constructor(IERC20 token_, BusinessRegistry registry_) {
        token = token_;
        registry = registry_;
        book = new InvoiceBook(registry_, address(this));
    }

    // ---------------------------------------------------------------- policy

    /// @notice Set the caller business's settlement policy. Keeps today's spend counter.
    function setPolicy(bytes32 business, uint128 perCap, uint128 dailyCap, uint64 validUntil) external {
        _onlyBusinessAccount(business);
        if (perCap == 0 || dailyCap < perCap || validUntil <= block.timestamp) revert BadPolicy();
        Policy storage p = _policies[business];
        p.enabled = true;
        p.perSettlementCap = perCap;
        p.dailyCap = dailyCap;
        p.validUntil = validUntil;
        emit PolicySet(business, perCap, dailyCap, validUntil);
    }

    /// @notice Turn the caller business's policy off. settle() then refuses it as payer.
    function disablePolicy(bytes32 business) external {
        _onlyBusinessAccount(business);
        _policies[business].enabled = false;
        emit PolicyDisabledEvent(business);
    }

    function policyOf(bytes32 business) external view returns (Policy memory) {
        return _policies[business];
    }

    // ---------------------------------------------------------------- quote

    /// @notice Net positions for a set of invoices. Same checks on the ids as settle(), no policy checks.
    /// @return parties  every business in the set
    /// @return nets     net position per party (positive = receives, negative = pays); sums to 0
    /// @return gross    sum of all invoice amounts
    /// @return netMovement sum of positive nets = what actually moves
    /// @return payer    the single net payer, or 0 if there is not exactly one
    function quote(bytes32[] calldata ids)
        external
        view
        returns (bytes32[] memory parties, int256[] memory nets, uint256 gross, uint256 netMovement, bytes32 payer)
    {
        _checkIds(ids);
        uint256 n;
        (parties, nets, n, gross) = _nets(ids);
        assembly ("memory-safe") {
            mstore(parties, n)
            mstore(nets, n)
        }
        uint256 payers;
        for (uint256 i; i < n; ++i) {
            if (nets[i] > 0) netMovement += uint256(nets[i]);
            else if (nets[i] < 0) {
                payers++;
                payer = parties[i];
            }
        }
        if (payers != 1) payer = bytes32(0);
    }

    // ---------------------------------------------------------------- settle

    /// @notice Settle a cycle. Must be sent by the single net payer's account.
    /// @param ids      invoice ids (<= 8, no duplicates, all Registered and due)
    /// @param maxDebit the most the payer agrees to pay; must be <= its per-settlement cap
    /// @param deadline unix time after which this call is refused
    function settle(bytes32[] calldata ids, uint256 maxDebit, uint64 deadline)
        external
        nonReentrant
        returns (bytes32 cycleId)
    {
        if (block.timestamp > deadline) revert DeadlinePassed();
        _checkIds(ids);

        Cycle memory c = _cycle(ids);
        if (msg.sender != c.payerAccount) revert NotPayer();
        _spend(c, maxDebit);

        // Effects.
        cycleId = keccak256(abi.encode(block.chainid, address(this), ids));
        book.markSettled(ids, cycleId);

        // Interactions: payer -> each receiver, exact positive net.
        for (uint256 i; i < c.n; ++i) {
            if (c.nets[i] > 0) {
                token.safeTransferFrom(c.payerAccount, registry.accountOf(c.parties[i]), uint256(c.nets[i]));
                emit NetTransfer(cycleId, c.payer, c.parties[i], uint256(c.nets[i]));
            }
        }
        emit NettingSettled(cycleId, c.payer, c.gross, c.debit, ids);
    }

    // ---------------------------------------------------------------- internals

    /// @dev Nets of a cycle plus its single payer; reverts WrongPayerCount unless exactly one.
    function _cycle(bytes32[] calldata ids) private view returns (Cycle memory c) {
        (c.parties, c.nets, c.n, c.gross) = _nets(ids);
        c.payerIdx = type(uint256).max;
        for (uint256 i; i < c.n; ++i) {
            if (c.nets[i] < 0) {
                if (c.payerIdx != type(uint256).max) revert WrongPayerCount();
                c.payerIdx = i;
            }
        }
        if (c.payerIdx == type(uint256).max) revert WrongPayerCount();
        c.payer = c.parties[c.payerIdx];
        c.payerAccount = registry.accountOf(c.payer);
        c.debit = uint256(-c.nets[c.payerIdx]);
    }

    /// @dev Payer policy checks, then books the debit against today's spend.
    function _spend(Cycle memory c, uint256 maxDebit) private {
        Policy storage p = _policies[c.payer];
        if (!p.enabled) revert PolicyDisabled();
        if (block.timestamp > p.validUntil) revert PolicyExpired();
        for (uint256 i; i < c.n; ++i) {
            if (i != c.payerIdx && !registry.isAllowed(c.payer, c.parties[i])) revert NotAllowedCounterparty();
        }
        if (c.debit > maxDebit || maxDebit > p.perSettlementCap) revert CapExceeded();
        uint64 today = uint64(block.timestamp - (block.timestamp % 1 days));
        if (p.dayStart != today) {
            p.dayStart = today;
            p.spentToday = 0;
        }
        uint256 spent = uint256(p.spentToday) + c.debit;
        if (spent > p.dailyCap) revert DailyCapExceeded();
        p.spentToday = uint128(spent);
    }

    function _onlyBusinessAccount(bytes32 business) private view {
        (address account,,, bool active) = registry.resolve(business);
        if (!active) revert UnknownBusiness();
        if (msg.sender != account) revert NotBusinessAccount();
    }

    function _checkIds(bytes32[] calldata ids) private view {
        uint256 len = ids.length;
        if (len == 0) revert EmptyCycle();
        if (len > MAX_INVOICES) revert TooManyInvoices();
        for (uint256 i; i < len; ++i) {
            for (uint256 j; j < i; ++j) {
                if (ids[i] == ids[j]) revert DuplicateInvoice();
            }
            InvoiceBook.Status s = book.status(ids[i]);
            if (s == InvoiceBook.Status.None) revert UnknownInvoice();
            if (s == InvoiceBook.Status.Settled) revert AlreadySettled();
        }
    }

    /// @dev Builds the party list and net positions. Arrays are sized MAX_PARTIES; `n` is the real count.
    function _nets(bytes32[] calldata ids)
        private
        view
        returns (bytes32[] memory parties, int256[] memory nets, uint256 n, uint256 gross)
    {
        parties = new bytes32[](MAX_PARTIES);
        nets = new int256[](MAX_PARTIES);
        for (uint256 i; i < ids.length; ++i) {
            InvoiceBook.Invoice memory inv = book.getInvoice(ids[i]);
            if (block.timestamp < inv.dueDate) revert NotDue();
            // amount <= type(uint128).max is enforced by InvoiceBook, so int256 casts are safe.
            int256 amt = int256(inv.amount);
            gross += inv.amount;
            uint256 d;
            (d, n) = _indexOf(parties, n, inv.debtor);
            nets[d] -= amt;
            uint256 c;
            (c, n) = _indexOf(parties, n, inv.creditor);
            nets[c] += amt;
        }
    }

    function _indexOf(bytes32[] memory parties, uint256 n, bytes32 who) private pure returns (uint256, uint256) {
        for (uint256 i; i < n; ++i) {
            if (parties[i] == who) return (i, n);
        }
        if (n == MAX_PARTIES) revert TooManyParties();
        parties[n] = who;
        return (n, n + 1);
    }
}
