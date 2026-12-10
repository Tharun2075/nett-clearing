// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {BusinessRegistry} from "../../src/BusinessRegistry.sol";
import {InvoiceBook} from "../../src/InvoiceBook.sol";
import {ClearingHouse} from "../../src/ClearingHouse.sol";
import {NettAccount} from "../../src/NettAccount.sol";
import {NettAccountFactory} from "../../src/NettAccountFactory.sol";
import {IEntryPointV07} from "../NettAccount.t.sol";

interface ITusd8 {
    function version() external view returns (string memory);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice Full Nett flow on a fork of Aevum testnet with the REAL tUSD8 and the EntryPoint
///         deployed there. Run: forge test --match-path 'test/fork/*' --fork-url aevum
contract AevumForkTest is Test {
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address internal constant EP = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address internal constant SENDER_CREATOR = 0xEFC2c1444eBCC4Db75e7613d20C6a62fF67A167C;

    IERC20 internal tusd = IERC20(TUSD8);
    IEntryPointV07 internal ep = IEntryPointV07(EP);
    BusinessRegistry internal reg;
    ClearingHouse internal ch;
    InvoiceBook internal book;
    NettAccountFactory internal factory;
    NettAccount internal acctN;

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal sessionPk = 0x5E55;
    mapping(bytes32 => address) internal acctOf;
    mapping(bytes32 => uint256) internal pkOf;
    uint256 internal nonce;

    bytes32 internal constant N = keccak256("Nett Foods");
    bytes32 internal constant P = keccak256("Pune Packaging");
    bytes32 internal constant C = keccak256("Chennai Cartons");

    function setUp() public {
        // Fork-only suite: plain `forge test` (chain 31337) skips it; `make test-fork` runs it on Aevum.
        if (block.chainid != 44005) vm.skip(true);
        if (EP.code.length == 0) vm.etch(EP, vm.parseBytes(vm.readFile("test/fixtures/EntryPointV07.hex")));
        if (SENDER_CREATOR.code.length == 0) {
            vm.etch(SENDER_CREATOR, vm.parseBytes(vm.readFile("test/fixtures/SenderCreatorV07.hex")));
        }
        reg = new BusinessRegistry();
        ch = new ClearingHouse(tusd, reg);
        book = ch.book();
        factory = new NettAccountFactory(IEntryPoint(EP));
    }

    /// @dev tUSD8 (FiatToken v2 style) has no ERC-5267 eip712Domain(); check name/version and
    ///      recompute DOMAIN_SEPARATOR from ("tUSD8", "2", 44005, token).
    function test_realTusd8_domain() public view {
        assertEq(IERC20Metadata(TUSD8).decimals(), 6);
        assertEq(IERC20Metadata(TUSD8).name(), "tUSD8");
        assertEq(ITusd8(TUSD8).version(), "2");
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("tUSD8"),
                keccak256("2"),
                block.chainid,
                TUSD8
            )
        );
        assertEq(ITusd8(TUSD8).DOMAIN_SEPARATOR(), expected);
        assertGt(EP.code.length, 0);
    }

    /// @dev N's smart account is created by initCode inside the first UserOp (owner op that
    ///      registers N, sets its policy, allows P and C, approves the ClearingHouse and grants a
    ///      session key). The session key then settles 3 invoices: only 400_000 tUSD8 moves.
    function test_threeInvoiceSettle_realTusd8_sessionKey() public {
        address owner = vm.addr(ownerPk);
        address session = vm.addr(sessionPk);
        address payable bundler = payable(makeAddr("bundler"));
        address account = factory.getAddress(owner, 0);
        assertEq(account.code.length, 0);
        vm.deal(account, 1 ether);
        deal(TUSD8, account, 1_000_000);

        pkOf[N] = uint256(keccak256("N signer"));
        acctOf[N] = account;
        _addBiz(P, "Pune Packaging");
        _addBiz(C, "Chennai Cartons");

        // 1) Owner op with initCode: deploy + set everything up in one batch.
        address[] memory targets = new address[](6);
        bytes[] memory datas = new bytes[](6);
        targets[0] = address(reg);
        datas[0] = abi.encodeCall(BusinessRegistry.registerBusiness, (N, account, vm.addr(pkOf[N]), keccak256("N")));
        targets[1] = address(ch);
        datas[1] = abi.encodeCall(ClearingHouse.setPolicy, (N, 500_000, 1_000_000, uint64(block.timestamp + 30 days)));
        targets[2] = address(reg);
        datas[2] = abi.encodeCall(BusinessRegistry.setCounterparty, (N, P, true));
        targets[3] = address(reg);
        datas[3] = abi.encodeCall(BusinessRegistry.setCounterparty, (N, C, true));
        targets[4] = TUSD8;
        datas[4] = abi.encodeCall(IERC20.approve, (address(ch), type(uint256).max));
        targets[5] = account;
        datas[5] = abi.encodeCall(
            NettAccount.setSessionKey,
            (session, address(ch), ClearingHouse.settle.selector, 500_000, uint48(block.timestamp + 1 days))
        );
        bytes memory initCode =
            abi.encodePacked(address(factory), abi.encodeCall(NettAccountFactory.createAccount, (owner, 0)));
        _handle(
            _userOp(
                account, initCode, abi.encodeCall(NettAccount.executeBatch, (targets, new uint256[](0), datas)), ownerPk
            ),
            bundler
        );
        assertGt(account.code.length, 0);
        assertEq(reg.accountOf(N), account);
        acctN = NettAccount(payable(account));
        assertEq(acctN.sessionOf(session).maxDebit, 500_000);

        // 2) Three co-signed invoices: N->P 1.0, P->C 0.8, C->N 0.6 tUSD8.
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = _invoice(N, P, 1_000_000);
        ids[1] = _invoice(P, C, 800_000);
        ids[2] = _invoice(C, N, 600_000);
        (,, uint256 gross, uint256 netMovement, bytes32 payer) = ch.quote(ids);
        assertEq(gross, 2_400_000);
        assertEq(netMovement, 400_000);
        assertEq(payer, N);

        // 3) Session-key op settles the cycle.
        uint256 pBefore = tusd.balanceOf(acctOf[P]);
        uint256 cBefore = tusd.balanceOf(acctOf[C]);
        bytes memory settleCall = abi.encodeCall(
            NettAccount.execute,
            (address(ch), 0, abi.encodeCall(ClearingHouse.settle, (ids, 450_000, uint64(block.timestamp + 1 hours))))
        );
        _handle(_userOp(account, "", settleCall, sessionPk), bundler);

        assertEq(tusd.balanceOf(account), 600_000);
        assertEq(tusd.balanceOf(acctOf[P]) - pBefore, 200_000);
        assertEq(tusd.balanceOf(acctOf[C]) - cBefore, 200_000);
        assertEq(tusd.balanceOf(address(ch)), 0);
        for (uint256 i; i < 3; ++i) {
            assertEq(uint8(book.status(ids[i])), uint8(InvoiceBook.Status.Settled));
        }
    }

    // ------------------------------------------------------------ helpers

    function _addBiz(bytes32 id, string memory name) internal {
        address acct = makeAddr(string.concat(name, "-account"));
        pkOf[id] = uint256(keccak256(abi.encode(name, "signer")));
        acctOf[id] = acct;
        vm.prank(acct);
        reg.registerBusiness(id, acct, vm.addr(pkOf[id]), keccak256(bytes(name)));
    }

    function _invoice(bytes32 debtor, bytes32 creditor, uint256 amount) internal returns (bytes32) {
        InvoiceBook.Invoice memory inv = InvoiceBook.Invoice({
            debtor: debtor,
            creditor: creditor,
            amount: amount,
            dueDate: uint64(block.timestamp),
            refHash: keccak256(abi.encode("ref", nonce)),
            termsHash: keccak256("net-30"),
            nonce: ++nonce
        });
        bytes32 d = book.hashInvoice(inv);
        return book.registerInvoice(inv, _sig(pkOf[debtor], d), _sig(pkOf[creditor], d));
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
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
        op.accountGasLimits = bytes32((uint256(1_500_000) << 128) | uint256(1_500_000));
        op.preVerificationGas = 60_000;
        op.gasFees = bytes32((uint256(1 gwei) << 128) | uint256(2 gwei));
        op.signature = _sig(pk, MessageHashUtils.toEthSignedMessageHash(ep.getUserOpHash(op)));
    }

    function _handle(PackedUserOperation memory op, address payable bundler) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.recordLogs();
        vm.prank(bundler, bundler);
        ep.handleOps(ops, bundler);
        // UserOperationEvent(bytes32 indexed, address indexed, address indexed, uint256, bool success, uint256, uint256)
        bytes32 sig = keccak256("UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == sig) {
                (, bool success,,) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
                assertTrue(success, "user op execution failed");
                seen = true;
            }
        }
        assertTrue(seen, "no UserOperationEvent");
    }
}
