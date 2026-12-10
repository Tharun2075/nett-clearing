// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {NettBase} from "./NettBase.sol";
import {InvoiceBook} from "../src/InvoiceBook.sol";
import {ClearingHouse} from "../src/ClearingHouse.sol";

contract ClearingHouseTest is NettBase {
    bytes32 N;
    bytes32 P;
    bytes32 C;
    bytes32 i1;
    bytes32 i2;
    bytes32 i3;
    uint64 constant FAR = type(uint64).max;

    function setUp() public override {
        super.setUp();
        N = _addBiz("Northwind");
        P = _addBiz("PrintHouse");
        C = _addBiz("Cartage");
        // Demo story: N->P 1.0, P->C 0.8, C->N 0.6 (tUSD8, 6 decimals).
        i1 = _invoice(N, P, 1_000_000);
        i2 = _invoice(P, C, 800_000);
        i3 = _invoice(C, N, 600_000);
    }

    function _armN() internal {
        _arm(N, _ids(P, C), 500_000, 1_000_000, 400_000);
    }

    function _settleN(uint256 maxDebit) internal returns (bytes32) {
        vm.prank(acctOf[N]);
        return ch.settle(_ids(i1, i2, i3), maxDebit, FAR);
    }

    // ------------------------------------------------------------ quote

    function test_quote_demoCycle() public view {
        (bytes32[] memory parties, int256[] memory nets, uint256 gross, uint256 move, bytes32 payer) =
            ch.quote(_ids(i1, i2, i3));
        assertEq(parties.length, 3);
        assertEq(parties[0], N);
        assertEq(parties[1], P);
        assertEq(parties[2], C);
        assertEq(nets[0], -400_000);
        assertEq(nets[1], 200_000);
        assertEq(nets[2], 200_000);
        assertEq(gross, 2_400_000);
        assertEq(move, 400_000);
        assertEq(payer, N);
    }

    // ------------------------------------------------------------ settle happy path

    function test_settle_demoCycle_exactPayouts() public {
        _armN();
        bytes32 expectedCycle = keccak256(abi.encode(block.chainid, address(ch), _ids(i1, i2, i3)));
        vm.expectEmit(true, true, true, true, address(ch));
        emit ClearingHouse.NetTransfer(expectedCycle, N, P, 200_000);
        vm.expectEmit(true, true, true, true, address(ch));
        emit ClearingHouse.NetTransfer(expectedCycle, N, C, 200_000);
        vm.expectEmit(true, true, false, true, address(ch));
        emit ClearingHouse.NettingSettled(expectedCycle, N, 2_400_000, 400_000, _ids(i1, i2, i3));

        uint256 g = gasleft();
        bytes32 cycle = _settleN(400_000);
        g -= gasleft();
        console2.log("settle(3 invoices) gas:", g);

        assertEq(cycle, expectedCycle);
        assertEq(usd.balanceOf(acctOf[N]), 0);
        assertEq(usd.balanceOf(acctOf[P]), 200_000);
        assertEq(usd.balanceOf(acctOf[C]), 200_000);
        assertEq(usd.balanceOf(address(ch)), 0, "clearing house never holds funds");
        assertEq(uint8(book.status(i1)), uint8(InvoiceBook.Status.Settled));
        assertEq(uint8(book.status(i3)), uint8(InvoiceBook.Status.Settled));
        assertEq(ch.policyOf(N).spentToday, 400_000);
    }

    function test_settle_twice_alreadySettled() public {
        _armN();
        usd.mint(acctOf[N], 400_000);
        _settleN(400_000);
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.AlreadySettled.selector);
        ch.settle(_ids(i1, i2, i3), 400_000, FAR);
    }

    // ------------------------------------------------------------ id checks

    function test_settle_emptyCycle() public {
        vm.expectRevert(ClearingHouse.EmptyCycle.selector);
        ch.settle(new bytes32[](0), 1, FAR);
    }

    function test_settle_tooManyInvoices() public {
        vm.expectRevert(ClearingHouse.TooManyInvoices.selector);
        ch.settle(new bytes32[](9), 1, FAR);
    }

    function test_settle_duplicateId() public {
        vm.expectRevert(ClearingHouse.DuplicateInvoice.selector);
        ch.settle(_ids(i1, i2, i1), 1, FAR);
    }

    function test_settle_unknownId() public {
        vm.expectRevert(ClearingHouse.UnknownInvoice.selector);
        ch.settle(_ids(i1, bytes32("ghost")), 1, FAR);
    }

    function test_settle_deadlinePassed() public {
        _armN();
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.DeadlinePassed.selector);
        ch.settle(_ids(i1, i2, i3), 400_000, uint64(block.timestamp - 1));
    }

    function test_settle_notDue() public {
        InvoiceBook.Invoice memory inv = _inv(N, P, 10);
        inv.dueDate = uint64(block.timestamp + 1 days);
        bytes32 id = _register(inv);
        _arm(N, _ids(P), 100, 100, 10);
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.NotDue.selector);
        ch.settle(_ids(id), 10, FAR);
        vm.warp(block.timestamp + 1 days);
        vm.prank(acctOf[N]);
        ch.settle(_ids(id), 10, FAR);
        assertEq(usd.balanceOf(acctOf[P]), 10);
    }

    // ------------------------------------------------------------ who and policy

    function test_settle_notPayer() public {
        _armN();
        vm.prank(acctOf[P]);
        vm.expectRevert(ClearingHouse.NotPayer.selector);
        ch.settle(_ids(i1, i2, i3), 400_000, FAR);
        vm.expectRevert(ClearingHouse.NotPayer.selector);
        ch.settle(_ids(i1, i2, i3), 400_000, FAR);
    }

    function test_settle_noPolicy() public {
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.PolicyDisabled.selector);
        ch.settle(_ids(i1, i2, i3), 400_000, FAR);
    }

    function test_settle_policyDisabled() public {
        _armN();
        vm.prank(acctOf[N]);
        ch.disablePolicy(N);
        vm.expectRevert(ClearingHouse.PolicyDisabled.selector);
        _settleN(400_000);
    }

    function test_settle_policyExpired() public {
        _armN();
        vm.warp(block.timestamp + 31 days);
        vm.expectRevert(ClearingHouse.PolicyExpired.selector);
        _settleN(400_000);
    }

    function test_settle_notAllowedCounterparty() public {
        _arm(N, _ids(P), 500_000, 1_000_000, 400_000); // C not on N's list
        vm.expectRevert(ClearingHouse.NotAllowedCounterparty.selector);
        _settleN(400_000);
    }

    function test_settle_debitAboveMaxDebit() public {
        _armN();
        vm.expectRevert(ClearingHouse.CapExceeded.selector);
        _settleN(399_999);
    }

    function test_settle_maxDebitAbovePolicyCap() public {
        _armN();
        vm.expectRevert(ClearingHouse.CapExceeded.selector);
        _settleN(500_001);
    }

    function test_settle_debitAbovePolicyCap() public {
        _arm(N, _ids(P, C), 300_000, 1_000_000, 400_000);
        vm.expectRevert(ClearingHouse.CapExceeded.selector);
        _settleN(400_000);
    }

    function test_settle_dailyCap_andNextDayReset() public {
        _arm(N, _ids(P, C), 500_000, 600_000, 1_200_000);
        _settleN(400_000);
        // A second identical story the same day would take N to 800k > 600k.
        bytes32 j1 = _invoice(N, P, 1_000_000);
        bytes32 j2 = _invoice(P, C, 800_000);
        bytes32 j3 = _invoice(C, N, 600_000);
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.DailyCapExceeded.selector);
        ch.settle(_ids(j1, j2, j3), 400_000, FAR);
        vm.warp(block.timestamp + 1 days);
        vm.prank(acctOf[N]);
        ch.settle(_ids(j1, j2, j3), 400_000, FAR);
        assertEq(usd.balanceOf(acctOf[P]), 400_000);
        assertEq(ch.policyOf(N).spentToday, 400_000);
    }

    function test_settle_twoPayers() public {
        bytes32 a = _invoice(N, P, 100);
        bytes32 b = _invoice(C, P, 100);
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.WrongPayerCount.selector);
        ch.settle(_ids(a, b), 100, FAR);
        (,,,, bytes32 payer) = ch.quote(_ids(a, b));
        assertEq(payer, bytes32(0));
    }

    function test_settle_balancedCycle_noPayer() public {
        bytes32 a = _invoice(N, P, 100);
        bytes32 b = _invoice(P, N, 100);
        vm.prank(acctOf[N]);
        vm.expectRevert(ClearingHouse.WrongPayerCount.selector);
        ch.settle(_ids(a, b), 100, FAR);
    }

    function test_settle_tooManyParties() public {
        bytes32[] memory biz = new bytes32[](9);
        for (uint256 i; i < 9; ++i) {
            biz[i] = _addBiz(string.concat("chain-", vm.toString(i)));
        }
        bytes32[] memory ids = new bytes32[](8);
        for (uint256 i; i < 8; ++i) {
            ids[i] = _invoice(biz[i], biz[i + 1], 10);
        }
        vm.expectRevert(ClearingHouse.TooManyParties.selector);
        ch.quote(ids);
        vm.prank(acctOf[biz[0]]);
        vm.expectRevert(ClearingHouse.TooManyParties.selector);
        ch.settle(ids, 10, FAR);
    }

    function test_settle_insufficientBalance_isAtomic() public {
        _arm(N, _ids(P, C), 500_000, 1_000_000, 250_000); // needs 400k
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientBalance.selector, acctOf[N], 50_000, 200_000
            )
        );
        _settleN(400_000);
        assertEq(uint8(book.status(i1)), uint8(InvoiceBook.Status.Registered));
        assertEq(usd.balanceOf(acctOf[P]), 0);
        assertEq(ch.policyOf(N).spentToday, 0);
    }

    // ------------------------------------------------------------ setPolicy

    function test_setPolicy_authAndValidation() public {
        vm.expectRevert(ClearingHouse.NotBusinessAccount.selector);
        ch.setPolicy(N, 1, 1, FAR);
        vm.expectRevert(ClearingHouse.UnknownBusiness.selector);
        ch.setPolicy(keccak256("nobody"), 1, 1, FAR);

        vm.startPrank(acctOf[N]);
        vm.expectRevert(ClearingHouse.BadPolicy.selector);
        ch.setPolicy(N, 0, 1, FAR);
        vm.expectRevert(ClearingHouse.BadPolicy.selector);
        ch.setPolicy(N, 2, 1, FAR);
        vm.expectRevert(ClearingHouse.BadPolicy.selector);
        ch.setPolicy(N, 1, 1, uint64(block.timestamp));
        vm.expectEmit(true, false, false, true, address(ch));
        emit ClearingHouse.PolicySet(N, 5, 10, FAR);
        ch.setPolicy(N, 5, 10, FAR);
        vm.stopPrank();

        ClearingHouse.Policy memory p = ch.policyOf(N);
        assertTrue(p.enabled);
        assertEq(p.perSettlementCap, 5);
        assertEq(p.dailyCap, 10);
    }

    function test_disablePolicy_onlyAccount() public {
        _armN();
        vm.expectRevert(ClearingHouse.NotBusinessAccount.selector);
        ch.disablePolicy(N);
    }

    // ------------------------------------------------------------ fuzz

    function testFuzz_maxDebitBounds(uint256 maxDebit) public {
        _armN();
        maxDebit = bound(maxDebit, 0, 2_000_000);
        bool ok = maxDebit >= 400_000 && maxDebit <= 500_000;
        if (!ok) vm.expectRevert(ClearingHouse.CapExceeded.selector);
        _settleN(maxDebit);
        if (ok) assertEq(usd.balanceOf(acctOf[N]), 0);
    }

    /// @notice Random graphs: nets always sum to 0, net movement <= gross, and when there is one
    ///         payer, settle moves exactly the nets (no token created, lost or left in the house).
    function testFuzz_conservation(uint256 seed, uint8 nParties, uint8 nInvoices) public {
        bytes32[] memory ids = _randomInvoices(seed, bound(nParties, 3, 6), bound(nInvoices, 1, 8));
        (bytes32[] memory parties, int256[] memory nets, uint256 gross, uint256 move, bytes32 payer) = ch.quote(ids);
        int256 sum;
        uint256 payers;
        for (uint256 i; i < parties.length; ++i) {
            sum += nets[i];
            if (nets[i] < 0) payers++;
        }
        assertEq(sum, 0, "nets sum to zero");
        assertLe(move, gross);

        if (payers != 1) {
            assertEq(payer, bytes32(0));
            vm.prank(acctOf[parties[0]]);
            vm.expectRevert(ClearingHouse.WrongPayerCount.selector);
            ch.settle(ids, type(uint128).max, FAR);
            return;
        }
        _settleAndCheckDeltas(ids, parties, nets, payer, move);
    }

    function _randomInvoices(uint256 seed, uint256 np, uint256 ni) internal returns (bytes32[] memory ids) {
        bytes32[] memory biz = new bytes32[](np);
        for (uint256 i; i < np; ++i) {
            biz[i] = _addBiz(string.concat("fuzz-", vm.toString(i)));
        }
        ids = new bytes32[](ni);
        for (uint256 k; k < ni; ++k) {
            uint256 r = uint256(keccak256(abi.encode(seed, k)));
            uint256 d = r % np;
            uint256 c = (d + 1 + (r >> 8) % (np - 1)) % np;
            ids[k] = _invoice(biz[d], biz[c], 1 + (r >> 16) % 1e12);
        }
    }

    function _settleAndCheckDeltas(
        bytes32[] memory ids,
        bytes32[] memory parties,
        int256[] memory nets,
        bytes32 payer,
        uint256 move
    ) internal {
        bytes32[] memory others = new bytes32[](parties.length - 1);
        uint256 o;
        for (uint256 i; i < parties.length; ++i) {
            if (parties[i] != payer) others[o++] = parties[i];
        }
        _arm(payer, others, type(uint128).max, type(uint128).max, move);

        uint256[] memory before = new uint256[](parties.length);
        for (uint256 i; i < parties.length; ++i) {
            before[i] = usd.balanceOf(acctOf[parties[i]]);
        }
        vm.prank(acctOf[payer]);
        ch.settle(ids, move, FAR);

        int256 deltaSum;
        for (uint256 i; i < parties.length; ++i) {
            int256 delta = int256(usd.balanceOf(acctOf[parties[i]])) - int256(before[i]);
            assertEq(delta, nets[i], "balance change == net");
            deltaSum += delta;
        }
        assertEq(deltaSum, 0);
        assertEq(usd.balanceOf(address(ch)), 0);
    }
}
