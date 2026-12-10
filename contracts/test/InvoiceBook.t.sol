// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {NettBase} from "./NettBase.sol";
import {InvoiceBook} from "../src/InvoiceBook.sol";
import {ClearingHouse} from "../src/ClearingHouse.sol";

contract InvoiceBookTest is NettBase {
    bytes32 N;
    bytes32 P;
    bytes32 C;

    function setUp() public override {
        super.setUp();
        N = _addBiz("Northwind");
        P = _addBiz("PrintHouse");
        C = _addBiz("Cartage");
    }

    function test_register_storesAndEmits() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 1_000_000);
        bytes32 expected = book.hashInvoice(inv);
        vm.expectEmit(true, true, true, true);
        emit InvoiceBook.InvoiceRegistered(expected, N, P, 1_000_000);
        bytes32 id = _register(inv);
        assertEq(id, expected);
        assertEq(uint8(book.status(id)), uint8(InvoiceBook.Status.Registered));
        InvoiceBook.Invoice memory got = book.getInvoice(id);
        assertEq(got.debtor, N);
        assertEq(got.creditor, P);
        assertEq(got.amount, 1_000_000);
        assertEq(got.refHash, inv.refHash);
    }

    function test_register_forgedDebtorSignature() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 1);
        bytes32 d = book.hashInvoice(inv);
        // Creditor signs both slots: the debtor never agreed.
        vm.expectRevert(InvoiceBook.BadDebtorSignature.selector);
        book.registerInvoice(inv, _sig(pkOf[P], d), _sig(pkOf[P], d));
    }

    function test_register_forgedCreditorSignature() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 1);
        bytes32 d = book.hashInvoice(inv);
        vm.expectRevert(InvoiceBook.BadCreditorSignature.selector);
        book.registerInvoice(inv, _sig(pkOf[N], d), _sig(pkOf[C], d));
    }

    function test_register_garbageSignature() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 1);
        bytes32 d = book.hashInvoice(inv);
        vm.expectRevert(InvoiceBook.BadDebtorSignature.selector);
        book.registerInvoice(inv, hex"1234", _sig(pkOf[P], d));
    }

    function test_register_signatureFromOtherChainRejected() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 1);
        uint256 realChain = block.chainid;
        vm.chainId(1);
        bytes32 foreign = book.hashInvoice(inv);
        vm.chainId(realChain);
        assertTrue(foreign != book.hashInvoice(inv));
        vm.expectRevert(InvoiceBook.BadDebtorSignature.selector);
        book.registerInvoice(inv, _sig(pkOf[N], foreign), _sig(pkOf[P], foreign));
    }

    function test_register_signatureForOtherBookRejected() public {
        ClearingHouse ch2 = new ClearingHouse(IERC20(address(usd)), reg);
        InvoiceBook.Invoice memory inv = _inv(N, P, 1);
        bytes32 other = ch2.book().hashInvoice(inv);
        vm.expectRevert(InvoiceBook.BadDebtorSignature.selector);
        book.registerInvoice(inv, _sig(pkOf[N], other), _sig(pkOf[P], other));
    }

    function test_register_duplicate() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 5);
        bytes32 id = _register(inv);
        bytes memory ds = _sig(pkOf[N], id);
        bytes memory cs = _sig(pkOf[P], id);
        vm.expectRevert(InvoiceBook.DuplicateInvoice.selector);
        book.registerInvoice(inv, ds, cs);
    }

    function test_register_inputChecks() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 0);
        vm.expectRevert(InvoiceBook.ZeroAmount.selector);
        book.registerInvoice(inv, "", "");
        inv.amount = uint256(type(uint128).max) + 1;
        vm.expectRevert(InvoiceBook.AmountTooLarge.selector);
        book.registerInvoice(inv, "", "");
        inv.amount = 1;
        inv.creditor = N;
        vm.expectRevert(InvoiceBook.SelfInvoice.selector);
        book.registerInvoice(inv, "", "");
        inv.creditor = keccak256("nobody");
        vm.expectRevert(InvoiceBook.UnknownBusiness.selector);
        book.registerInvoice(inv, "", "");
    }

    function test_register_afterSignerRotation_oldKeyRejected() public {
        uint256 newPk = 0xBEEF;
        vm.prank(acctOf[N]);
        reg.setSigner(N, vm.addr(newPk));
        InvoiceBook.Invoice memory inv = _inv(N, P, 7);
        bytes32 d = book.hashInvoice(inv);
        vm.expectRevert(InvoiceBook.BadDebtorSignature.selector);
        book.registerInvoice(inv, _sig(pkOf[N], d), _sig(pkOf[P], d));
        book.registerInvoice(inv, _sig(newPk, d), _sig(pkOf[P], d));
    }

    function test_markSettled_onlyClearingHouse() public {
        bytes32 id = _invoice(N, P, 1);
        vm.expectRevert(InvoiceBook.NotClearingHouse.selector);
        book.markSettled(_ids(id), bytes32("x"));
        assertEq(book.clearingHouse(), address(ch));
    }

    function test_markSettled_unknownId() public {
        vm.prank(address(ch));
        vm.expectRevert(abi.encodeWithSelector(InvoiceBook.NotRegistered.selector, bytes32("nope")));
        book.markSettled(_ids(bytes32("nope")), bytes32("x"));
    }
}
