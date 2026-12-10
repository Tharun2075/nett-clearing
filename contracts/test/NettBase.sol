// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BusinessRegistry} from "../src/BusinessRegistry.sol";
import {InvoiceBook} from "../src/InvoiceBook.sol";
import {ClearingHouse} from "../src/ClearingHouse.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @dev Shared setup: token, registry, clearing house, and helpers to add businesses and
///      register co-signed invoices. Business accounts here are plain addresses (vm.prank);
///      NettAccount.t.sol covers the smart-account path.
abstract contract NettBase is Test {
    MockUSD8 internal usd;
    BusinessRegistry internal reg;
    ClearingHouse internal ch;
    InvoiceBook internal book;

    mapping(bytes32 id => address) internal acctOf;
    mapping(bytes32 id => uint256) internal pkOf;
    uint256 internal invoiceNonce;

    uint256 internal constant T0 = 1_750_000_000;

    function setUp() public virtual {
        vm.warp(T0);
        usd = new MockUSD8();
        reg = new BusinessRegistry();
        ch = new ClearingHouse(IERC20(address(usd)), reg);
        book = ch.book();
    }

    function _addBiz(string memory name) internal returns (bytes32 id) {
        id = keccak256(bytes(name));
        address acct = makeAddr(string.concat(name, "-account"));
        uint256 pk = uint256(keccak256(abi.encode(name, "signer")));
        acctOf[id] = acct;
        pkOf[id] = pk;
        vm.prank(acct);
        reg.registerBusiness(id, acct, vm.addr(pk), keccak256(bytes(name)));
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _inv(bytes32 debtor, bytes32 creditor, uint256 amount) internal returns (InvoiceBook.Invoice memory) {
        return InvoiceBook.Invoice({
            debtor: debtor,
            creditor: creditor,
            amount: amount,
            dueDate: uint64(block.timestamp),
            refHash: keccak256(abi.encode("ref", invoiceNonce)),
            termsHash: keccak256("net-30"),
            nonce: ++invoiceNonce
        });
    }

    function _register(InvoiceBook.Invoice memory inv) internal returns (bytes32 id) {
        bytes32 d = book.hashInvoice(inv);
        id = book.registerInvoice(inv, _sig(pkOf[inv.debtor], d), _sig(pkOf[inv.creditor], d));
    }

    function _invoice(bytes32 debtor, bytes32 creditor, uint256 amount) internal returns (bytes32) {
        return _register(_inv(debtor, creditor, amount));
    }

    /// @dev Payer setup: policy, counterparties, balance, approval.
    function _arm(bytes32 payer, bytes32[] memory others, uint128 perCap, uint128 dailyCap, uint256 balance)
        internal
    {
        address a = acctOf[payer];
        vm.startPrank(a);
        ch.setPolicy(payer, perCap, dailyCap, uint64(block.timestamp + 30 days));
        for (uint256 i; i < others.length; ++i) {
            reg.setCounterparty(payer, others[i], true);
        }
        usd.approve(address(ch), type(uint256).max);
        vm.stopPrank();
        usd.mint(a, balance);
    }

    function _ids(bytes32 a) internal pure returns (bytes32[] memory r) {
        r = new bytes32[](1);
        r[0] = a;
    }

    function _ids(bytes32 a, bytes32 b) internal pure returns (bytes32[] memory r) {
        r = new bytes32[](2);
        r[0] = a;
        r[1] = b;
    }

    function _ids(bytes32 a, bytes32 b, bytes32 c) internal pure returns (bytes32[] memory r) {
        r = new bytes32[](3);
        r[0] = a;
        r[1] = b;
        r[2] = c;
    }
}
