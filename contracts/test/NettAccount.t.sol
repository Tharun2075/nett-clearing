// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {NettBase} from "./NettBase.sol";
import {NettAccount} from "../src/NettAccount.sol";
import {NettAccountFactory} from "../src/NettAccountFactory.sol";
import {ClearingHouse} from "../src/ClearingHouse.sol";
import {InvoiceBook} from "../src/InvoiceBook.sol";

/// @dev The parts of EntryPoint v0.7 the tests call (the real bytecode is etched in setUp).
interface IEntryPointV07 {
    error FailedOp(uint256 opIndex, string reason);
    error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner);

    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(PackedUserOperation calldata userOp) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256);
}

/// @dev Shared setup: real EntryPoint v0.7 + SenderCreator etched at their canonical addresses.
abstract contract EntryPointBase is NettBase {
    address internal constant EP = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address internal constant SENDER_CREATOR = 0xEFC2c1444eBCC4Db75e7613d20C6a62fF67A167C;
    IEntryPointV07 internal ep = IEntryPointV07(EP);
    address payable internal bundler = payable(makeAddr("bundler"));

    function _etchEntryPoint() internal {
        if (EP.code.length == 0) vm.etch(EP, vm.parseBytes(vm.readFile("test/fixtures/EntryPointV07.hex")));
        if (SENDER_CREATOR.code.length == 0) {
            vm.etch(SENDER_CREATOR, vm.parseBytes(vm.readFile("test/fixtures/SenderCreatorV07.hex")));
        }
    }

    function _userOp(address sender, bytes memory initCode, bytes memory callData, uint256 pk)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        op.sender = sender;
        op.nonce = ep.getNonce(sender, 0);
        op.initCode = initCode;
        op.callData = callData;
        op.accountGasLimits = bytes32((uint256(1_000_000) << 128) | uint256(1_000_000));
        op.preVerificationGas = 60_000;
        op.gasFees = bytes32((uint256(1 gwei) << 128) | uint256(2 gwei));
        op.signature = _sig(pk, MessageHashUtils.toEthSignedMessageHash(ep.getUserOpHash(op)));
    }

    function _handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        ep.handleOps(ops, bundler);
    }
}

contract NettAccountTest is EntryPointBase {
    NettAccountFactory internal factory;
    NettAccount internal account;
    uint256 internal ownerPk = 0xA11CE;
    uint256 internal sessionPk = 0x5E55;
    address internal owner;
    address internal sessionKey;

    bytes32 internal N;
    bytes32 internal P;
    bytes32 internal C;
    bytes32[] internal ids;

    uint128 internal constant SESSION_CAP = 500_000;

    function setUp() public override {
        super.setUp();
        _etchEntryPoint();
        owner = vm.addr(ownerPk);
        sessionKey = vm.addr(sessionPk);
        factory = new NettAccountFactory(IEntryPoint(EP));
        account = factory.createAccount(owner, 0);
        vm.deal(address(account), 1 ether);

        // Business N's on-chain account is the smart account.
        N = keccak256("Nett Foods");
        pkOf[N] = uint256(keccak256("N signer"));
        acctOf[N] = address(account);
        vm.prank(address(account));
        reg.registerBusiness(N, address(account), vm.addr(pkOf[N]), keccak256("N"));
        P = _addBiz("Pune Packaging");
        C = _addBiz("Chennai Cartons");

        bytes32[] memory others = new bytes32[](2);
        others[0] = P;
        others[1] = C;
        _arm(N, others, 500_000, 1_000_000, 1_000_000);

        ids.push(_invoice(N, P, 1_000_000));
        ids.push(_invoice(P, C, 800_000));
        ids.push(_invoice(C, N, 600_000));

        vm.prank(owner);
        account.setSessionKey(
            sessionKey, address(ch), ClearingHouse.settle.selector, SESSION_CAP, uint48(block.timestamp + 1 days)
        );
    }

    function _settleCall(uint256 maxDebit) internal view returns (bytes memory) {
        return abi.encodeCall(
            NettAccount.execute,
            (address(ch), 0, abi.encodeCall(ClearingHouse.settle, (ids, maxDebit, uint64(block.timestamp + 1 hours))))
        );
    }

    function _expectAA23(bytes4 err) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPointV07.FailedOpWithRevert.selector, 0, "AA23 reverted", abi.encodeWithSelector(err)
            )
        );
    }

    // ------------------------------------------------------------ happy paths

    function test_ownerOp_ok() public {
        address spender = makeAddr("spender");
        bytes memory cd =
            abi.encodeCall(NettAccount.execute, (address(usd), 0, abi.encodeCall(usd.approve, (spender, 77))));
        _handle(_userOp(address(account), "", cd, ownerPk));
        assertEq(usd.allowance(address(account), spender), 77);
        assertEq(ep.getNonce(address(account), 0), 1);
    }

    function test_sessionSettle_ok() public {
        uint256 pBefore = usd.balanceOf(acctOf[P]);
        uint256 cBefore = usd.balanceOf(acctOf[C]);
        _handle(_userOp(address(account), "", _settleCall(450_000), sessionPk));
        assertEq(usd.balanceOf(address(account)), 600_000);
        assertEq(usd.balanceOf(acctOf[P]) - pBefore, 200_000);
        assertEq(usd.balanceOf(acctOf[C]) - cBefore, 200_000);
        for (uint256 i; i < 3; ++i) {
            assertEq(uint8(book.status(ids[i])), uint8(InvoiceBook.Status.Settled));
        }
    }

    function test_initCode_deploysAccount() public {
        address owner2 = vm.addr(0xB0B);
        address predicted = factory.getAddress(owner2, 7);
        assertEq(predicted.code.length, 0);
        vm.deal(predicted, 1 ether);
        bytes memory initCode =
            abi.encodePacked(address(factory), abi.encodeCall(NettAccountFactory.createAccount, (owner2, 7)));
        bytes memory cd = abi.encodeCall(NettAccount.execute, (makeAddr("anyone"), 0, ""));
        _handle(_userOp(predicted, initCode, cd, 0xB0B));
        assertGt(predicted.code.length, 0);
        assertEq(NettAccount(payable(predicted)).owner(), owner2);
    }

    // ------------------------------------------------------------ session refusals

    function test_session_wrongTarget() public {
        bytes memory cd = abi.encodeCall(
            NettAccount.execute,
            (address(usd), 0, abi.encodeCall(ClearingHouse.settle, (ids, 450_000, uint64(block.timestamp + 1 hours))))
        );
        PackedUserOperation memory op = _userOp(address(account), "", cd, sessionPk);
        _expectAA23(NettAccount.WrongTarget.selector);
        _handle(op);
    }

    function test_session_wrongSelector_inner() public {
        bytes memory cd = abi.encodeCall(
            NettAccount.execute,
            (address(ch), 0, abi.encodeCall(ClearingHouse.setPolicy, (N, 1e12, 1e12, uint64(block.timestamp + 9 days))))
        );
        PackedUserOperation memory op = _userOp(address(account), "", cd, sessionPk);
        _expectAA23(NettAccount.WrongSelector.selector);
        _handle(op);
    }

    function test_session_wrongSelector_outer() public {
        bytes memory cd = abi.encodeCall(NettAccount.revokeSessionKey, (sessionKey));
        PackedUserOperation memory op = _userOp(address(account), "", cd, sessionPk);
        _expectAA23(NettAccount.WrongSelector.selector);
        _handle(op);
    }

    function test_session_valueNotAllowed() public {
        bytes memory cd = abi.encodeCall(
            NettAccount.execute,
            (address(ch), 1, abi.encodeCall(ClearingHouse.settle, (ids, 450_000, uint64(block.timestamp + 1 hours))))
        );
        PackedUserOperation memory op = _userOp(address(account), "", cd, sessionPk);
        _expectAA23(NettAccount.ValueNotAllowed.selector);
        _handle(op);
    }

    function test_session_capExceeded() public {
        PackedUserOperation memory op = _userOp(address(account), "", _settleCall(SESSION_CAP + 1), sessionPk);
        _expectAA23(NettAccount.CapExceeded.selector);
        _handle(op);
    }

    function test_session_revoked() public {
        vm.prank(owner);
        account.revokeSessionKey(sessionKey);
        PackedUserOperation memory op = _userOp(address(account), "", _settleCall(450_000), sessionPk);
        _expectAA23(NettAccount.SessionRevoked.selector);
        _handle(op);
        vm.expectRevert(NettAccount.SessionRevoked.selector);
        account.checkSessionCall(sessionKey, _settleCall(450_000));
    }

    function test_session_expired() public {
        vm.warp(block.timestamp + 1 days + 1);
        PackedUserOperation memory op = _userOp(address(account), "", _settleCall(450_000), sessionPk);
        vm.expectRevert(abi.encodeWithSelector(IEntryPointV07.FailedOp.selector, 0, "AA22 expired or not due"));
        _handle(op);
        vm.expectRevert(NettAccount.SessionExpired.selector);
        account.checkSessionCall(sessionKey, _settleCall(450_000));
    }

    function test_setSessionKey_pastExpiry() public {
        vm.prank(owner);
        vm.expectRevert(NettAccount.SessionExpired.selector);
        account.setSessionKey(makeAddr("k2"), address(ch), ClearingHouse.settle.selector, 1, uint48(block.timestamp));
    }

    function test_setSessionKey_onlySettleSelector() public {
        vm.prank(owner);
        vm.expectRevert(NettAccount.WrongSelector.selector);
        account.setSessionKey(makeAddr("k2"), address(ch), ClearingHouse.setPolicy.selector, 1, uint48(block.timestamp + 1));
    }

    function test_unknownSigner_AA24() public {
        PackedUserOperation memory op = _userOp(address(account), "", _settleCall(450_000), 0xBAD);
        vm.expectRevert(abi.encodeWithSelector(IEntryPointV07.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_settleSelector_matchesClearingHouse() public view {
        assertEq(account.SETTLE_SELECTOR(), ClearingHouse.settle.selector);
    }

    function test_checkSessionCall_ok() public view {
        assertTrue(account.checkSessionCall(sessionKey, _settleCall(SESSION_CAP)));
    }

    // ------------------------------------------------------------ access + factory

    function test_execute_onlyOwnerOrEntryPoint() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(NettAccount.NotOwnerOrEntryPoint.selector);
        account.execute(address(usd), 0, "");
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(NettAccount.NotOwnerOrEntryPoint.selector);
        account.setSessionKey(makeAddr("k3"), address(ch), ClearingHouse.settle.selector, 1, uint48(block.timestamp + 1));
    }

    function test_validateUserOp_onlyEntryPoint() public {
        PackedUserOperation memory op;
        vm.expectRevert(NettAccount.NotEntryPoint.selector);
        account.validateUserOp(op, bytes32(0), 0);
    }

    function test_factory_idempotent_and_implLocked() public {
        assertEq(address(factory.createAccount(owner, 0)), address(account));
        assertEq(factory.getAddress(owner, 0), address(account));
        NettAccount impl = factory.accountImplementation();
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        impl.initialize(owner);
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        account.initialize(makeAddr("thief"));
    }
}
