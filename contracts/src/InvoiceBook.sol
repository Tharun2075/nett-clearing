// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {BusinessRegistry} from "./BusinessRegistry.sol";

/// @title InvoiceBook
/// @notice Holds invoices that BOTH sides signed (EIP-712). An invoice id is its EIP-712 digest, so
///         the same invoice cannot be registered twice and a signature made for another chain or
///         another book never matches. Only the ClearingHouse that deployed this book can mark
///         invoices settled. No admin, no upgrades.
contract InvoiceBook is EIP712 {
    struct Invoice {
        bytes32 debtor;
        bytes32 creditor;
        uint256 amount;
        uint64 dueDate;
        bytes32 refHash;
        bytes32 termsHash;
        uint256 nonce;
    }

    enum Status {
        None,
        Registered,
        Settled
    }

    bytes32 public constant INVOICE_TYPEHASH = keccak256(
        "Invoice(bytes32 debtor,bytes32 creditor,uint256 amount,uint64 dueDate,bytes32 refHash,bytes32 termsHash,uint256 nonce)"
    );

    BusinessRegistry public immutable registry;
    address public immutable clearingHouse;

    mapping(bytes32 id => Invoice) private _invoices;
    mapping(bytes32 id => Status) public status;

    event InvoiceRegistered(bytes32 indexed id, bytes32 indexed debtor, bytes32 indexed creditor, uint256 amount);
    event InvoiceSettled(bytes32 indexed id, bytes32 indexed cycleId);

    error ZeroAmount();
    error AmountTooLarge();
    error SelfInvoice();
    error UnknownBusiness();
    error BadDebtorSignature();
    error BadCreditorSignature();
    error DuplicateInvoice();
    error NotClearingHouse();
    error NotRegistered(bytes32 id);

    constructor(BusinessRegistry registry_, address clearingHouse_) EIP712("Nett InvoiceBook", "1") {
        registry = registry_;
        clearingHouse = clearingHouse_;
    }

    /// @notice Register an invoice signed by the debtor's and the creditor's registered signers.
    ///         Anyone may submit it (e.g. the agent's relayer).
    function registerInvoice(Invoice calldata inv, bytes calldata debtorSig, bytes calldata creditorSig)
        external
        returns (bytes32 id)
    {
        if (inv.amount == 0) revert ZeroAmount();
        if (inv.amount > type(uint128).max) revert AmountTooLarge();
        if (inv.debtor == inv.creditor) revert SelfInvoice();

        id = hashInvoice(inv);
        _checkParties(inv.debtor, inv.creditor);
        if (status[id] != Status.None) revert DuplicateInvoice();
        if (!_signedBy(id, debtorSig, registry.signerOf(inv.debtor))) revert BadDebtorSignature();
        if (!_signedBy(id, creditorSig, registry.signerOf(inv.creditor))) revert BadCreditorSignature();

        _invoices[id] = inv;
        status[id] = Status.Registered;
        emit InvoiceRegistered(id, inv.debtor, inv.creditor, inv.amount);
    }

    function _checkParties(bytes32 debtor, bytes32 creditor) private view {
        if (!registry.isActive(debtor) || !registry.isActive(creditor)) revert UnknownBusiness();
    }

    function _signedBy(bytes32 digest, bytes calldata sig, address signer) private pure returns (bool) {
        (address who, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, sig);
        return err == ECDSA.RecoverError.NoError && who == signer;
    }

    /// @notice Mark invoices settled. Only the ClearingHouse, inside one settle() call.
    function markSettled(bytes32[] calldata ids, bytes32 cycleId) external {
        if (msg.sender != clearingHouse) revert NotClearingHouse();
        for (uint256 i; i < ids.length; ++i) {
            if (status[ids[i]] != Status.Registered) revert NotRegistered(ids[i]);
            status[ids[i]] = Status.Settled;
            emit InvoiceSettled(ids[i], cycleId);
        }
    }

    function getInvoice(bytes32 id) external view returns (Invoice memory) {
        return _invoices[id];
    }

    /// @notice The EIP-712 digest both parties sign. It is also the invoice id.
    function hashInvoice(Invoice calldata inv) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    INVOICE_TYPEHASH,
                    inv.debtor,
                    inv.creditor,
                    inv.amount,
                    inv.dueDate,
                    inv.refHash,
                    inv.termsHash,
                    inv.nonce
                )
            )
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
