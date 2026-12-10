// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {BusinessRegistry} from "../src/BusinessRegistry.sol";

contract BusinessRegistryTest is Test {
    BusinessRegistry reg;
    bytes32 constant A = keccak256("Northwind");
    bytes32 constant B = keccak256("PrintHouse");
    address acctA = makeAddr("acctA");
    address acctB = makeAddr("acctB");
    address signerA = makeAddr("signerA");
    address signerB = makeAddr("signerB");

    function setUp() public {
        reg = new BusinessRegistry();
        vm.prank(acctA);
        reg.registerBusiness(A, acctA, signerA, keccak256("profileA"));
    }

    function test_register_resolves() public view {
        (address account, address signer, bytes32 profile, bool active) = reg.resolve(A);
        assertEq(account, acctA);
        assertEq(signer, signerA);
        assertEq(profile, keccak256("profileA"));
        assertTrue(active);
        assertEq(reg.idOf(acctA), A);
        assertEq(reg.accountOf(A), acctA);
        assertEq(reg.signerOf(A), signerA);
    }

    function test_register_emits() public {
        vm.expectEmit(true, true, false, true);
        emit BusinessRegistry.BusinessRegistered(B, acctB, signerB, bytes32(0));
        vm.prank(acctB);
        reg.registerBusiness(B, acctB, signerB, bytes32(0));
    }

    function test_register_onlyTheAccountItself() public {
        vm.expectRevert(BusinessRegistry.NotAccount.selector);
        reg.registerBusiness(B, acctB, signerB, bytes32(0));
    }

    function test_register_rejectsZeroes() public {
        vm.startPrank(acctB);
        vm.expectRevert(BusinessRegistry.ZeroId.selector);
        reg.registerBusiness(bytes32(0), acctB, signerB, bytes32(0));
        vm.expectRevert(BusinessRegistry.ZeroAddress.selector);
        reg.registerBusiness(B, acctB, address(0), bytes32(0));
        vm.stopPrank();
    }

    function test_register_idTaken() public {
        vm.prank(acctB);
        vm.expectRevert(BusinessRegistry.AlreadyRegistered.selector);
        reg.registerBusiness(A, acctB, signerB, bytes32(0));
    }

    function test_register_accountInUse() public {
        vm.prank(acctA);
        vm.expectRevert(BusinessRegistry.AccountInUse.selector);
        reg.registerBusiness(B, acctA, signerB, bytes32(0));
    }

    function test_setSigner_onlyAccount() public {
        vm.expectRevert(BusinessRegistry.NotAccount.selector);
        reg.setSigner(A, signerB);
        vm.prank(acctA);
        reg.setSigner(A, signerB);
        assertEq(reg.signerOf(A), signerB);
    }

    function test_counterparty_allowAndRevoke() public {
        vm.prank(acctB);
        reg.registerBusiness(B, acctB, signerB, bytes32(0));
        assertFalse(reg.isAllowed(A, B));
        vm.prank(acctA);
        reg.setCounterparty(A, B, true);
        assertTrue(reg.isAllowed(A, B));
        assertFalse(reg.isAllowed(B, A), "allow list is one-way");
        vm.prank(acctA);
        reg.setCounterparty(A, B, false);
        assertFalse(reg.isAllowed(A, B));
    }

    function test_counterparty_rejectsSelfUnknownAndStrangers() public {
        vm.startPrank(acctA);
        vm.expectRevert(BusinessRegistry.SelfCounterparty.selector);
        reg.setCounterparty(A, A, true);
        vm.expectRevert(BusinessRegistry.UnknownBusiness.selector);
        reg.setCounterparty(A, B, true);
        vm.stopPrank();
        vm.prank(acctB);
        vm.expectRevert(BusinessRegistry.NotAccount.selector);
        reg.setCounterparty(A, B, true);
    }

    function test_unknownBusiness_isInactive() public view {
        assertFalse(reg.isActive(B));
        assertEq(reg.accountOf(B), address(0));
    }
}
