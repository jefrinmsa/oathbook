// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {OathBook, IPlanResolver, IPlanRecords} from "../src/OathBook.sol";
import {OathHook} from "../src/OathHook.sol";
import {OathHookFactory} from "../src/OathHookFactory.sol";
import {OathRouter} from "../src/OathRouter.sol";
import {OathScore, IFleetView} from "../src/OathScore.sol";
import {OathScoreSync} from "../src/OathScoreSync.sol";
import {OathFleet, IFleetResolver, IFleetScore} from "../src/OathFleet.sol";
import {ScriptedReferenceFeed} from "../src/ScriptedReferenceFeed.sol";
import {TestToken} from "./PrototypeOne.t.sol";

/// @dev Name-aware stand-in for the ENSv2 permissioned resolver: records per DNS name, roles per key or root,
///      and no per-name scoping (as documented for the live resolver).
contract NamedResolverFixture is IPlanResolver, IFleetResolver {
    address private immutable admin;
    mapping(bytes32 => address) public addrs;
    mapping(bytes32 => mapping(bytes32 => string)) private texts;
    mapping(bytes32 => mapping(bytes32 => bytes)) private datas;
    mapping(address => bool) public rootWriter;
    mapping(bytes32 => mapping(address => bool)) public keyWriter;

    error Denied();

    constructor() {
        admin = msg.sender;
    }

    function grantRoot(address account) external {
        if (msg.sender != admin) revert Denied();
        rootWriter[account] = true;
    }

    function grantKey(string calldata key, address account) external {
        if (msg.sender != admin) revert Denied();
        keyWriter[keccak256(bytes(key))][account] = true;
    }

    function _check(string memory key) private view {
        if (msg.sender != admin && !rootWriter[msg.sender] && !keyWriter[keccak256(bytes(key))][msg.sender]) {
            revert Denied();
        }
    }

    function setText(bytes calldata name, string calldata key, string calldata value) external {
        _check(key);
        texts[keccak256(name)][keccak256(bytes(key))] = value;
    }

    function setAddress(bytes calldata name, uint256, bytes calldata value) external {
        _check("addr");
        addrs[keccak256(name)] = value.length == 20 ? address(bytes20(value)) : address(0);
    }

    function setData(bytes calldata name, string calldata key, bytes calldata value) external {
        _check(key);
        datas[keccak256(name)][keccak256(bytes(key))] = value;
    }

    function text(bytes memory name, string memory key) public view returns (string memory) {
        return texts[keccak256(name)][keccak256(bytes(key))];
    }

    function data(bytes memory name, string memory key) public view returns (bytes memory) {
        return datas[keccak256(name)][keccak256(bytes(key))];
    }

    function resolve(bytes calldata name, bytes calldata payload) external view returns (bytes memory) {
        if (bytes4(payload) == IPlanRecords.addr.selector) return abi.encode(addrs[keccak256(name)]);
        (, string memory key) = abi.decode(payload[4:], (bytes32, string));
        return abi.encode(text(name, key));
    }
}

contract FleetTest is Test {
    uint160 private constant LOWER = TickMath.MIN_SQRT_PRICE + 1;
    uint160 private constant UPPER = TickMath.MAX_SQRT_PRICE - 1;
    bytes private constant PARENT_DNS = hex"0f6f617468626f6f6b2d6167656e74730365746800";
    bytes32 private parentNode;

    PoolManager private manager;
    NamedResolverFixture private resolver;
    TestToken private usd;
    TestToken private weth;
    OathBook private book;
    OathRouter private router;
    ScriptedReferenceFeed private feed;
    OathScore private score;
    OathScoreSync private sync;
    OathFleet private fleet;
    OathHook private hook;
    PoolSwapTest private swapper;
    PoolKey private keyA;
    PoolKey private keyB;
    bytes32 private poolA;
    bytes32 private poolB;

    uint256 private treasuryKey = 0xA11CE;
    uint256 private payrollKey = 0xB0B;
    uint256 private walletKey = 0xC0FFEE; // a consented account of the treasury agent
    uint256 private strangerKey = 0xBAD;
    address private treasury;
    address private payroll;
    address private consented;
    address private stranger;
    address private market = makeAddr("market");
    uint256 private nonce;

    function setUp() public {
        parentNode = keccak256(abi.encodePacked(keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256("oathbook-agents")));
        treasury = vm.addr(treasuryKey);
        payroll = vm.addr(payrollKey);
        consented = vm.addr(walletKey);
        stranger = vm.addr(strangerKey);
        manager = new PoolManager(address(this));
        resolver = new NamedResolverFixture();
        TestToken a = new TestToken("USD", treasury);
        TestToken b = new TestToken("WETH", treasury);
        (usd, weth) = (a, b);
        // The parent name resolves to the treasury agent (the book's default identity).
        resolver.setAddress(PARENT_DNS, 60, abi.encodePacked(treasury));
        book = new OathBook(usd, 1 ether, 1 hours, resolver, parentNode, PARENT_DNS);
        router = new OathRouter(manager);
        feed = new ScriptedReferenceFeed(address(this));
        score = new OathScore(book, OathScore.Params(3, 10, 5 ether, 50 ether, 30, 10 minutes, 15 minutes, 50 ether));
        sync = new OathScoreSync(score);
        fleet = new OathFleet(resolver, book, IFleetScore(address(score)), PARENT_DNS, parentNode);
        book.configureSettlement(feed, address(this), 15 minutes);
        book.configureScore(score);
        book.configureRegistrar(address(fleet));
        score.configureFleet(IFleetView(address(fleet)));
        resolver.grantRoot(address(fleet));
        string[4] memory scoreKeys = [string("oath.score"), "oath.tier", "oath.markout", "oath.fleet"];
        for (uint256 i; i < 4; ++i) resolver.grantKey(scoreKeys[i], address(sync));

        OathHookFactory factory = new OathHookFactory();
        hook = factory.deploy(_salt(factory), manager, book, address(router));
        book.configureHook(address(hook));
        (Currency c0, Currency c1) = address(usd) < address(weth)
            ? (Currency.wrap(address(usd)), Currency.wrap(address(weth)))
            : (Currency.wrap(address(weth)), Currency.wrap(address(usd)));
        keyA = PoolKey(c0, c1, 0x800000, 60, IHooks(address(hook)));
        keyB = PoolKey(c0, c1, 0x800000, 10, IHooks(address(hook)));
        poolA = PoolId.unwrap(PoolIdLibrary.toId(keyA));
        poolB = PoolId.unwrap(PoolIdLibrary.toId(keyB));
        PoolModifyLiquidityTest liquidity = new PoolModifyLiquidityTest(manager);
        usd.approve(address(liquidity), type(uint256).max);
        weth.approve(address(liquidity), type(uint256).max);
        for (uint256 i; i < 2; ++i) {
            PoolKey memory k = i == 0 ? keyA : keyB;
            manager.initialize(k, uint160(1 << 96));
            book.configurePool(PoolId.unwrap(PoolIdLibrary.toId(k)), Currency.unwrap(k.currency0) == address(usd));
            liquidity.modifyLiquidity(k, ModifyLiquidityParams(-600, 600, 1000 ether, 0), "");
        }
        // Pool B prices the Oath lane from the agent's ENS oath.tier record, not from OathScore.
        hook.configureEnsPricing(poolB);
        swapper = new PoolSwapTest(manager);
        for (uint256 i; i < 5; ++i) {
            address who = [treasury, payroll, consented, market, stranger][i];
            deal(address(usd), who, 1000 ether);
            deal(address(weth), who, 1000 ether);
            vm.startPrank(who);
            usd.approve(address(book), type(uint256).max);
            usd.approve(address(router), type(uint256).max);
            weth.approve(address(router), type(uint256).max);
            usd.approve(address(swapper), type(uint256).max);
            weth.approve(address(swapper), type(uint256).max);
            vm.stopPrank();
        }
    }

    function _salt(OathHookFactory factory) private view returns (bytes32) {
        bytes32 initHash = keccak256(abi.encodePacked(type(OathHook).creationCode, abi.encode(manager, book, router)));
        for (uint256 i; i < 200_000; ++i) {
            address candidate = address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", factory, bytes32(i), initHash)))));
            if ((uint160(candidate) & Hooks.ALL_HOOK_MASK) == (Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG)) return bytes32(i);
        }
        revert("no salt");
    }

    // ---------------------------------------------------------------- helpers

    function _dns(string memory label) private pure returns (bytes memory) {
        return bytes.concat(bytes1(uint8(bytes(label).length)), bytes(label), PARENT_DNS);
    }

    function _spawn(string memory label, address wallet) private returns (bytes32) {
        return fleet.spawn(label, wallet, string.concat("# ", label, " agent"), string.concat("https://", label, ".example/mcp"));
    }

    function _reference(uint128 rate) private {
        uint64 at = uint64(vm.getBlockTimestamp());
        (, uint64 published) = feed.quotes(poolA, true, at);
        if (published != 0) return;
        for (uint256 i; i < 2; ++i) {
            bytes32 p = i == 0 ? poolA : poolB;
            feed.publish(p, true, at, rate);
            feed.publish(p, false, at, uint128(1e36 / uint256(rate)));
        }
    }

    function _plan(address trader, bytes32 pool, uint128 size) private returns (OathBook.Plan memory) {
        uint64 start = uint64(vm.getBlockTimestamp());
        return OathBook.Plan(trader, pool, true, size, size * 9 / 10, start + 1 hours, start + 2 hours, ++nonce);
    }

    function _announce(bytes32 node, OathBook.Plan memory p) private {
        _reference(1 ether);
        vm.startPrank(p.trader);
        fleet.publishPlan(node, book.publishedPlan(p));
        book.commit(p);
        vm.stopPrank();
    }

    function _fee() private returns (uint24 fee) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 signature = keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(manager) && logs[i].topics[0] == signature) {
                (,,,,, fee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
            }
        }
    }

    function _keep(bytes32 node, address trader, bytes32 pool) private returns (uint24 fee) {
        OathBook.Plan memory p = _plan(trader, pool, 2 ether);
        _announce(node, p);
        vm.warp(p.opensAt);
        _reference(1 ether);
        vm.recordLogs();
        vm.prank(trader);
        router.swapCommitted(pool == poolA ? keyA : keyB, p, LOWER);
        fee = _fee();
        vm.warp(p.closesAt);
        book.settle(p);
    }

    function _break(bytes32 node, address trader) private {
        OathBook.Plan memory p = _plan(trader, poolA, 2 ether);
        _announce(node, p);
        vm.warp(p.closesAt);
        _reference(1 ether);
        book.settle(p);
        assertEq(uint256(book.outcomes(book.planId(p))), uint256(OathBook.Outcome.Forfeited));
    }

    function _slice(uint256 signerKey, OathBook.Plan memory p, uint128 amount, uint256 sliceNonce)
        private
        view
        returns (bytes memory)
    {
        bytes32 digest = _hookDigest(book.planId(p), p, amount, sliceNonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _hookDigest(bytes32 id, OathBook.Plan memory p, uint128 amount, uint256 sliceNonce)
        private
        view
        returns (bytes32)
    {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Oathbook"),
                keccak256("2"),
                block.chainid,
                address(hook)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "Slice(bytes32 announcementId,bytes32 poolId,bool zeroForOne,int256 amountSpecified,uint256 sliceNonce,uint256 deadline)"
                ),
                id,
                p.poolId,
                p.zeroForOne,
                -int256(uint256(amount)),
                sliceNonce,
                uint256(p.closesAt)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    // ---------------------------------------------------------------- fleet and ENS records

    function testSpawnWritesAgentRecordsAndLinksTheBook() public {
        bytes32 node = _spawn("treasury", treasury);
        bytes memory dns = _dns("treasury");
        assertEq(node, keccak256(abi.encodePacked(parentNode, keccak256("treasury"))));
        assertEq(resolver.addrs(keccak256(dns)), treasury);
        assertEq(resolver.text(dns, "agent-context"), "# treasury agent");
        assertEq(resolver.text(dns, "agent-endpoint[mcp]"), "https://treasury.example/mcp");
        assertEq(resolver.text(dns, "oath.status"), "active");
        // ENSIP-25: agent-registration[<ERC-7930 fleet address>][<label>] = "1".
        bytes memory chainRef;
        for (uint256 id = block.chainid; id != 0; id >>= 8) chainRef = bytes.concat(bytes1(uint8(id)), chainRef);
        bytes memory interop = bytes.concat(hex"00010000", bytes1(uint8(chainRef.length)), chainRef, hex"14", bytes20(address(fleet)));
        assertEq(resolver.text(dns, string.concat("agent-registration[", vm.toString(interop), "][treasury]")), "1");
        (bytes32 linked, bytes memory linkedDns) = book.traderName(treasury);
        assertEq(linked, node);
        assertEq(linkedDns, dns);
        vm.expectRevert(OathFleet.LabelTaken.selector);
        _spawn("treasury", payroll);
        vm.expectRevert();
        fleet.spawn("Bad.Label", payroll, "", "");
        vm.prank(stranger);
        vm.expectRevert(OathFleet.Unauthorized.selector);
        fleet.spawn("payroll", payroll, "", "");
    }

    /// Any wallet without a name may join as guest-*; it cannot take other labels or a second name.
    function testWalletsJoinAsGuests() public {
        _spawn("treasury", treasury);
        vm.prank(treasury);
        vm.expectRevert(OathFleet.WalletTaken.selector);
        fleet.join("guest-treasury");
        vm.startPrank(stranger);
        vm.expectRevert(OathFleet.InvalidLabel.selector);
        fleet.join("treasury2");
        vm.expectRevert(OathFleet.InvalidLabel.selector);
        fleet.join("guest-");
        vm.expectRevert(OathFleet.InvalidLabel.selector);
        fleet.join("guest-Bad");
        bytes32 node = fleet.join("guest-1");
        vm.expectRevert(OathFleet.WalletTaken.selector);
        fleet.join("guest-2");
        vm.stopPrank();
        (bytes32 linked,) = book.traderName(stranger);
        assertEq(linked, node);
        assertEq(resolver.addrs(keccak256(_dns("guest-1"))), stranger);
        assertEq(resolver.text(_dns("guest-1"), "oath.status"), "active");
        vm.prank(market);
        vm.expectRevert(OathFleet.LabelTaken.selector);
        fleet.join("guest-1");
    }

    /// The resolver has no per-name scoping, so the fleet enforces it: only a subname's agent writes its plan.
    function testOnlyTheSubnamesAgentCanPublishItsPlan() public {
        bytes32 treasuryNode = _spawn("treasury", treasury);
        bytes32 payrollNode = _spawn("payroll", payroll);
        vm.prank(payroll);
        vm.expectRevert(OathFleet.Unauthorized.selector);
        fleet.publishPlan(treasuryNode, "forged");
        vm.prank(treasury);
        vm.expectRevert(NamedResolverFixture.Denied.selector);
        resolver.setText(_dns("payroll"), "oath.plan", "forged");
        vm.prank(payroll);
        fleet.publishPlan(payrollNode, "payroll plan");
        assertEq(resolver.text(_dns("payroll"), "oath.plan"), "payroll plan");
        assertEq(resolver.text(_dns("treasury"), "oath.plan"), "");
    }

    /// The bots append the planner's note ("OATHAI1:" + JSON) after the ABI arguments of publishPlan. The extra
    /// bytes must be ignored: the call succeeds and only the plan reaches ENS.
    function testPlannerNoteAfterTheArgumentsIsIgnored() public {
        bytes32 node = _spawn("treasury", treasury);
        bytes memory call = abi.encodeCall(OathFleet.publishPlan, (node, "treasury plan"));
        bytes memory note = bytes('OATHAI1:{"by":"groq","model":"openai/gpt-oss-20b","why":"small, wide limit"}');
        vm.prank(treasury);
        (bool ok,) = address(fleet).call(bytes.concat(call, note));
        assertTrue(ok);
        assertEq(resolver.text(_dns("treasury"), "oath.plan"), "treasury plan");
    }

    /// Prune after two unexcused breaks in ten; a pruned name can no longer check in. Invariant 13: with two
    /// recent prunes, a new child is locked at T0 for five announcements.
    function testPruneAndRespawnLock() public {
        bytes32 payrollNode = _spawn("payroll", payroll);
        _break(payrollNode, payroll);
        vm.expectRevert(OathFleet.NotPrunable.selector);
        fleet.prune(payrollNode);
        _break(payrollNode, payroll);
        fleet.prune(payrollNode);
        assertEq(resolver.addrs(keccak256(_dns("payroll"))), address(0));
        assertEq(resolver.text(_dns("payroll"), "oath.status"), "pruned");
        string memory record = book.publishedPlan(_plan(payroll, poolA, 2 ether));
        vm.prank(payroll);
        vm.expectRevert(OathFleet.Unauthorized.selector);
        fleet.publishPlan(payrollNode, record);

        bytes32 dcaNode = _spawn("dca", stranger);
        _break(dcaNode, stranger);
        _break(dcaNode, stranger);
        fleet.prune(dcaNode);
        assertEq(fleet.recentPrunes(), 2);

        // Respawn: the new child starts locked at T0 for five announcements, even after three kept trades.
        bytes32 freshNode = _spawn("payroll2", payroll);
        assertEq(score.lockedAnnouncements(freshNode), 5);
        for (uint256 i; i < 3; ++i) _keep(freshNode, payroll, poolA);
        assertEq(score.tierOf(freshNode), 0, "locked");
        _keep(freshNode, payroll, poolA);
        _keep(freshNode, payroll, poolA);
        assertEq(score.lockedAnnouncements(freshNode), 0);
        assertEq(score.tierOf(freshNode), 1, "lock served");
        // After 30 days the prunes age out and new children are not locked.
        vm.warp(vm.getBlockTimestamp() + 31 days);
        assertEq(score.lockedAnnouncements(_spawn("fresh", consented)), 0);
    }

    /// ENSIP-28: owned accounts are listed with verified EIP-712 consent; ENSIP-31 payment preference.
    function testConsentedAccountsAndPaymentPreference() public {
        bytes32 node = _spawn("treasury", treasury);
        uint64 expires = uint64(vm.getBlockTimestamp() + 365 days);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(walletKey, fleet.consentDigest(node, consented, expires));
        // Consent signed by someone else is rejected.
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(strangerKey, fleet.consentDigest(node, consented, expires));
        vm.prank(treasury);
        vm.expectRevert(OathFleet.InvalidConsent.selector);
        fleet.addAccount(node, consented, expires, abi.encodePacked(r2, s2, v2));
        vm.prank(treasury);
        fleet.addAccount(node, consented, expires, abi.encodePacked(r, s, v));
        assertTrue(fleet.isConsented(node, consented));
        assertFalse(fleet.isConsented(node, stranger));
        bytes memory dns = _dns("treasury");
        string memory chain = vm.toString(block.chainid);
        assertEq(resolver.data(dns, string.concat("accounts[", chain, "]")), abi.encode(consented));
        assertEq(
            resolver.data(dns, string.concat("accounts[", chain, "][", vm.toLowercase(vm.toString(consented)), "]")),
            abi.encode(uint256(expires), abi.encodePacked(r, s, v))
        );
        // The type hash matches ENSIP-28.
        assertEq(
            keccak256("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)"),
            bytes32(0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d)
        );
        bytes memory preference = hex"0001000003aa36a7141111111111111111111111111111111111111111";
        vm.prank(treasury);
        fleet.setPaymentPreference(node, preference);
        assertEq(resolver.data(dns, "payment-preference"), preference);
    }

    // ---------------------------------------------------------------- signed slices

    /// Invariant 6: a slice signature is used once, for one announcement, pool and hook.
    function testConsentedAccountTradesWithSignedSlices() public {
        bytes32 node = _spawn("treasury", treasury);
        uint64 expires = uint64(vm.getBlockTimestamp() + 365 days);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(walletKey, fleet.consentDigest(node, consented, expires));
        vm.prank(treasury);
        fleet.addAccount(node, consented, expires, abi.encodePacked(r, s, v));
        OathBook.Plan memory p = _plan(treasury, poolA, 4 ether);
        _announce(node, p);
        vm.warp(p.opensAt);
        _reference(1 ether);

        // The consented wallet executes a slice it signed: Oath lane, filled against the treasury's plan.
        bytes memory signature = _slice(walletKey, p, 1 ether, 1);
        vm.recordLogs();
        vm.prank(consented);
        router.swapWithSlice(keyA, p, true, 1 ether, LOWER, 1, p.closesAt, signature);
        assertEq(_fee(), 3000);
        assertEq(book.remainingInput(p), 3 ether);
        // The same signature cannot be reused.
        vm.prank(consented);
        vm.expectRevert();
        router.swapWithSlice(keyA, p, true, 1 ether, LOWER, 1, p.closesAt, signature);
        // A stranger's signature is not accepted.
        bytes memory strangers = _slice(strangerKey, p, 1 ether, 2);
        vm.prank(stranger);
        vm.expectRevert();
        router.swapWithSlice(keyA, p, true, 1 ether, LOWER, 2, p.closesAt, strangers);
        // A slice signed for a different amount does not verify.
        bytes memory other = _slice(walletKey, p, 2 ether, 3);
        vm.prank(consented);
        vm.expectRevert();
        router.swapWithSlice(keyA, p, true, 1 ether, LOWER, 3, p.closesAt, other);
        // The agent itself can sign slices too.
        bytes memory own = _slice(treasuryKey, p, 2 ether, 4);
        vm.prank(stranger);
        router.swapWithSlice(keyA, p, true, 2 ether, LOWER, 4, p.closesAt, own);
        assertEq(book.remainingInput(p), 1 ether);
    }

    // ---------------------------------------------------------------- second pool reads ENS

    /// Pool B prices the agent from its ENS oath.tier record, without trusting OathScore.
    function testSecondPoolPricesFromTheEnsRecord() public {
        bytes32 node = _spawn("treasury", treasury);
        for (uint256 i; i < 3; ++i) _keep(node, treasury, poolA);
        assertEq(score.tierOf(node), 1);
        // OathScore says T1, but ENS still says nothing: pool B charges the T0 fee.
        assertEq(_keep(node, treasury, poolB), 3000);
        sync.syncToENS(treasury);
        assertEq(resolver.text(_dns("treasury"), "oath.tier"), "T1");
        assertEq(_keep(node, treasury, poolB), 1500);
        // Pool A keeps using OathScore directly.
        assertEq(_keep(node, treasury, poolA), 1500);
    }

    function testFleetRollUpOnTheParentName() public {
        bytes32 treasuryNode = _spawn("treasury", treasury);
        bytes32 payrollNode = _spawn("payroll", payroll);
        for (uint256 i; i < 3; ++i) _keep(treasuryNode, treasury, poolA);
        _break(payrollNode, payroll);
        sync.syncFleet();
        assertEq(resolver.text(PARENT_DNS, "oath.score"), "1"); // 3 kept (+3) and one forfeit (-2)
        assertEq(resolver.text(PARENT_DNS, "oath.fleet"), "agents=2;active=2;pruned=0");
    }

    // ---------------------------------------------------------------- liquidity cap and keeper

    /// Invariant 11: size stays under the tier share of the lowest recent liquidity.
    function testSizeCapFollowsTheLowestRecentLiquidity() public {
        bytes32 node = _spawn("treasury", treasury);
        _reference(1 ether);
        // Liquidity 1000e18 at price 1: T0 may announce up to 2% of the 1000-token virtual reserve.
        assertApproxEqRel(score.sizeCap(treasury, poolA), 20 ether, 0.001e18);
        OathBook.Plan memory big = _plan(treasury, poolA, 25 ether);
        vm.startPrank(treasury);
        fleet.publishPlan(node, book.publishedPlan(big));
        vm.expectRevert(OathBook.OverTier.selector);
        book.commit(big);
        vm.stopPrank();
    }

    /// poke() pays queued forfeits to LPs without a swap.
    function testPokePaysOutWithoutASwap() public {
        bytes32 node = _spawn("payroll", payroll);
        _break(node, payroll);
        uint256 pending = book.pendingPayout(poolA);
        assertGt(pending, 0);
        hook.poke(keyA);
        assertEq(book.pendingPayout(poolA), 0);
        assertEq(hook.totalDonated(), pending);
    }
}
